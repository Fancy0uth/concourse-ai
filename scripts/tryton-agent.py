"""One request per private pipe. Tryton owns every business write, including reversals."""
import contextlib
import json
import os
import re
import secrets
import sys
import tempfile
import warnings
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse, unquote
from uuid import UUID

DB = 'counter'
BUYER = 'LiveX Sandbox Customer'
CENT = Decimal(100)


class Refused(Exception):
    """Only these public diagnostic codes are passed to the caller."""


def require(condition, code='inconsistent'):
    if not condition:
        raise Refused(code)


def connect(directory, initial):
    base = Path(directory).resolve(strict=True)
    target = base / (DB + '.sqlite')
    require(base.is_dir() and not any(c in str(base) for c in '?#%'), 'path')
    require(not target.is_symlink() and target.resolve().parent == base, 'path')
    os.environ['TRYTOND_DATABASE__URI'] = 'sqlite://'
    os.environ['TRYTOND_DATABASE__PATH'] = base.as_posix()
    os.environ['TRYTOND_DATABASE__LIST'] = 'false'
    # This pipe-only lab never serves remote URLs. Do not wait for a LAN
    # reverse DNS lookup each time the ERP constructs an internal link.
    os.environ['TRYTOND_WEB__HOSTNAME'] = '127.0.0.1'
    warnings.filterwarnings('ignore', message='Timezone must be set to UTC')
    from trytond import backend, commandline, config
    db = backend.Database(DB)
    # An SQLite URI with a relative path on Windows may open at the drive root.
    if initial:
        target.touch(exist_ok=False)
    require(target.is_file(), 'path')
    raw = unquote(urlparse(db._make_uri()).path)
    require(Path(raw.lstrip('/') if os.name == 'nt' else raw).resolve() == target, 'path')
    connection = db.connect()._conn
    try:
        actual = connection.execute('PRAGMA database_list').fetchone()[-1]
        require(Path(actual).resolve(strict=True) == target, 'path')
    finally:
        connection.close()
    if initial:
        from trytond import admin
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            pw = Path(tmp) / 'admin.once'
            pw.write_text(secrets.token_urlsafe(48), encoding='utf8')
            os.environ['TRYTONPASSFILE'] = str(pw)
            opts = commandline.get_parser_admin().parse_args(
                ['-d', DB, '--email', '', '-u', 'sale', '--activate-dependencies'])
            opts.indexes, opts.email = True, ''
            commandline.config_log(opts)
            config.update_etc(opts.configfile)
            admin.run(opts)
            del os.environ['TRYTONPASSFILE']
    from proteus import config as client, Model, Wizard
    conf = client.set_trytond(DB)
    if initial:
        cny = Model.get('currency.currency')(name='Chinese Yuan', code='CNY',
            symbol='¥', rounding=Decimal('0.01'), digits=2)
        cny.save()
        store = Model.get('party.party')(name='LiveX T2')
        store.save()
        wizard = Wizard('company.company.config')
        wizard.execute('company')
        wizard.form.party = store
        wizard.form.currency = cny
        wizard.execute('add')
        conf._context = Model.get('res.user').get_preferences(True, {})
    require(conf.context.get('company'), 'setup')
    return conf


def label(line):
    number = line.get('jersey')
    if number is None:
        return key(line)
    require(isinstance(number, str) and re.fullmatch(r'[0-9]{1,2}', number), 'product')
    return key(line) + ' #' + number


def key(line):
    require(re.fullmatch(r'[\w.-]{1,64}', line['sku']) and
            1 <= len(line['size']) <= 30 and '@' not in line['size'], 'product')
    return line['sku'] + '@' + line['size']


class Ledger:
    def __init__(self, tx):
        from trytond.pool import Pool
        self.tx = tx
        model = Pool(DB).get
        self.Template = model('product.template')
        self.Product = model('product.product')
        self.Party = model('party.party')
        self.Note = model('ir.note')
        self.Sale = model('sale.sale')
        self.Line = model('sale.line')
        self.Move = model('stock.move')
        self.today = datetime.now(timezone.utc).date()
        self.unit, = model('product.uom').search([('name', '=', 'Unit')])
        self.cny, = model('currency.currency').search([('code', '=', 'CNY')])
        self.sup, self.sto, self.cus, self.wh = [
            model('stock.location').search([('code', '=', code)])[0]
            for code in ('SUP', 'STO', 'CUS', 'WH')]

    def stock(self, product, n, origin=None):
        src, dest = (self.sto, self.cus) if origin else (self.sup, self.sto)
        return dict(product=product.id, unit=self.unit.id, quantity=n,
            from_location=src.id, to_location=dest.id, planned_date=self.today,
            effective_date=self.today, unit_price=product.list_price_used,
            currency=self.cny.id, origin=origin)

    def seed(self, opening):
        require(not self.Sale.search([]) and not self.Product.search([]), 'setup')
        self.Party.create([{'name': BUYER, 'addresses': [('create', [{}])]}])
        templates = self.Template.create([
            dict(name=x['name'] + ' · ' + x['size'], type='goods', salable=True,
                 default_uom=self.unit.id, sale_uom=self.unit.id,
                 list_price=Decimal(x['price']) / CENT,
                 products=[('create', [{'suffix_code': key(x)}])]) for x in opening])
        rows = [self.stock(t.products[0], x['qty'])
                for t, x in zip(templates, opening) if x['qty']]
        self.Move.do(self.Move.create(rows))
        return {'products': len(templates), 'movements': len(rows)}

    def scope(self, org, claim):
        name = BUYER + ' ' + str(UUID(org))
        if claim:
            buyer, = self.Party.search([('name', '=', BUYER)])
            require(not self.Sale.search([]), 'scope')
            self.Party.write([buyer], {'name': name})
        matches = self.Party.search([('name', '=', name)])
        require(len(matches) == 1, 'scope')
        self.buyer, = matches

    def product(self, x):
        products = self.Product.search([('suffix_code', '=', key(x))])
        require(len(products) == 1, 'product')
        return products[0]

    def lookup(self, x):
        item = self.product(x)
        with self.tx.set_context(locations=[self.sto.id]):
            count = self.Product(item.id).quantity
        require(count == int(count) and count >= 0)
        return dict(sku=x['sku'], size=x['size'], price=int(item.list_price_used * CENT),
                    qty=int(count), currency='CNY', receipt='TRYTON-STO-' + str(item.id))

    def post(self, action, marker, payload, previous):
        sale = self.Sale(party=self.buyer, invoice_address=self.buyer.addresses[0],
            shipment_address=self.buyer.addresses[0], currency=self.cny,
            company=self.tx.context['company'], warehouse=self.wh,
            reference=payload['orderId'], comment=marker,
            invoice_method='manual', shipment_method='manual', sale_date=self.today)
        lines = []

        def line(qty, cents, label, product=None):
            lines.append(self.Line(sale=sale, type='line', product=product,
                quantity=qty, unit=self.unit, unit_price=Decimal(cents) / CENT,
                description=label))

        amount = payload['amount']
        if action == 'refund':
            require(previous and sum(r.total_amount for r in previous) * CENT >= amount,
                    'balance')
            # A commercial credit only. No money movement, restock or tax invoice.
            line(-1, amount, 'Commercial credit')
        else:
            require(not previous, 'duplicate')
            require(0 < len(payload['lines']) <= 10, 'product')
            total, variants, units = 0, set(), {}
            for x in payload['lines']:
                code = key(x)
                item = self.lookup(x)
                description = label(x)
                variant = (code, x.get('jersey'))
                require(variant not in variants and type(x['qty']) is int and x['qty'] > 0, 'stock')
                units[code] = units.get(code, 0) + x['qty']
                require(units[code] <= min(item['qty'], 9), 'stock')
                require(item['price'] == x['price'], 'price')
                variants.add(variant)
                total += x['price'] * x['qty']
                line(x['qty'], x['price'], description, self.product(x))
            if total != amount:
                require(total >= 20000 and total - amount == 3000, 'price')
                line(-1, 3000, 'Membership coupon')
        sale.lines = lines
        sale.save()
        self.Sale.quote([sale])
        self.Sale.confirm([sale])
        if action == 'order':
            moves = [self.stock(row.product, row.quantity, str(row))
                     for row in sale.lines if row.product]
            self.Move.do(self.Move.create(moves))

    def contact(self, data):
        payload = data['payload']
        ref = str(UUID(payload['reference']))
        name = 'LX-LEAD-' + ref
        require(payload['purpose'] in ('product', 'visit', 'support', 'demo'))
        live = data['action'] == 'lead'
        stamp = 'LX-' + str(UUID(data['id'])) + ' ' + payload['purpose']
        with self.tx.set_context(active_test=False):
            parties = self.Party.search([('name', '=', name)])
            if data['op'] == 'post' and live and not parties:
                party, = self.Party.create([dict(name=name)])
                self.Note.create([dict(resource=str(party), message=stamp)])
            elif data['op'] == 'post' and not live and len(parties) == 1 and parties[0].active:
                resource = str(parties[0])
                notes = self.Note.search([('resource', '=', resource)])
                require(any(n.message.endswith(' ' + payload['purpose']) for n in notes))
                self.Note.create([dict(resource=resource, message=stamp)])
                self.Party.write(parties, dict(active=False))
            parties = self.Party.search([('name', '=', name)])
            require(len(parties) == 1 and parties[0].active == live)
            notes = self.Note.search([('resource', '=', str(parties[0])), ('message', '=', stamp)])
            require(len(notes) == 1)
            return dict(id='TRYTON-PARTY-' + str(parties[0].id), reference=ref, active=bool(parties[0].active),
                        job=data['id'], action=data['action'], purpose=payload['purpose'])

    def execute(self, data):
        if data['op'] == 'seed':
            return self.seed(data['opening'])
        self.scope(data['org'], data['op'] == 'claim')
        if data['op'] in ('verify', 'claim'):
            return dict(company=self.tx.context['company'], currency=self.cny.code,
                        products=self.Product.search([], count=True))
        p = data['payload']
        if data['op'] == 'lookup':
            return self.lookup(p)
        if data['op'] in ('post', 'read') and data['action'] in ('lead', 'archive'):
            return self.contact(data)
        action, marker = data['action'], 'LX-' + str(UUID(data['id']))
        require(data['op'] in ('post', 'read') and action in ('order', 'refund'))
        require(re.fullmatch('LX-[A-F0-9]{16}', p['orderId']) and p['currency'] == 'CNY'
                and type(p['amount']) is int and p['amount'] > 0)
        existing = self.Sale.search([('comment', '=', marker)])
        if not existing and data['op'] == 'post':
            previous = self.Sale.search([('reference', '=', p['orderId'])])
            require(all(r.party == self.buyer and r.currency == self.cny and
                        r.state == 'confirmed' for r in previous))
            self.post(action, marker, p, previous)
            existing = self.Sale.search([('comment', '=', marker)])
        require(len(existing) == 1, 'missing')
        record, = existing
        signed = p['amount'] * (-1 if action == 'refund' else 1)
        require(record.state == 'confirmed' and record.currency == self.cny and
                record.reference == p['orderId'] and record.party == self.buyer and
                record.total_amount * CENT == signed)
        products = [x for x in record.lines if x.product]
        expected = sorted((key(x), x['qty'], x['price'], label(x)) for x in p.get('lines', []))
        actual = sorted((x.product.suffix_code, x.quantity, x.unit_price * CENT, x.description) for x in products)
        require(actual == expected and bool(products) == (action == 'order'))
        for row in products:
            moves = self.Move.search([('origin', '=', str(row))])
            require(len(moves) == 1 and moves[0].state == 'done' and
                    moves[0].product == row.product and moves[0].quantity == row.quantity and
                    moves[0].from_location == self.sto and moves[0].to_location == self.cus)
        return dict(id='TRYTON-SO-' + record.number, externalState=record.state,
            orderId=record.reference, amount=abs(signed), currency=record.currency.code,
            movements=len(products), job=data['id'], action=action)


def main():
    data = json.loads(sys.stdin.buffer.read(131072))
    conf = connect(sys.argv[1], data['op'] == 'seed')
    from trytond.transaction import Transaction
    with Transaction().start(DB, conf.user, context=conf.context,
            readonly=data['op'] in ('lookup', 'verify', 'read')) as tx:
        return Ledger(tx).execute(data)


if __name__ == '__main__':
    try:
        with contextlib.redirect_stdout(sys.stderr):
            response = {'ok': True, 'result': main()}
    except Refused as exc:
        response = {'ok': False, 'code': str(exc)}
    except Exception as exc:
        if '--diagnose' in sys.argv:
            raise
        response = {'ok': False, 'code': 'engine', 'cause': type(exc).__name__}
    print(json.dumps(response, ensure_ascii=True))
