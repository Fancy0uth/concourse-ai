import { cp, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { project, runtime } from './runtime.mjs';
import { freePort } from './workspace-postgres.mjs';
import { browserLab, click, has, capture, noOverflow } from './m4-browser-kit.mjs';
import { endpointMap, eventually } from './m4-lab-kit.mjs';

const kit = join(runtime, 'wp-lab');
const php = join(kit, 'php/php.exe');
const options = [
  '-n',
  '-d',
  'extension_dir=' + join(kit, 'php/ext'),
  '-d',
  'extension=pdo_sqlite',
  '-d',
  'extension=sqlite3',
  '-d',
  'extension=mbstring',
  '-d',
  'extension=openssl',
  '-d',
  'memory_limit=256M',
  '-d',
  'display_errors=1',
  '-d',
  'error_reporting=22527',
];
const secret = () => randomBytes(36).toString('hex');
await browserLab(async ({ f, page }) => {
  const a = f.client();
  await a.request('trial', {});
  const studio = await a.request('studio');
  const port = await freePort();
  const host = '127.0.0.1:' + port;
  const site = 'http://' + host;
  const title = '青岚沙丘节的集章口令';
  await a.request('knowledge', { type: 'text', title, content: title + '是雪松树梢。' });
  await a.request('draft', { revision: 1, draft: { ...studio.draft, origins: [site] } });
  await a.request('preview', { revision: 2, query: title });
  await a.request('publish', {
    revision: 2,
    note: '本站服务入口',
    channels: ['widget'],
    generations: { widget: 1 },
  });
  const { widget } = endpointMap(await a.request('studio'));
  const cwd = join(f.root, 'site');
  const content = join(cwd, 'wp-content');
  await cp(join(kit, 'core/wordpress'), cwd, { recursive: true });
  const adapter = join(kit, 'sqlite/sqlite-database-integration');
  await cp(adapter, join(content, 'plugins/sqlite-database-integration'), { recursive: true });
  await copyFile(join(adapter, 'db.copy'), join(content, 'db.php'));
  await mkdir(join(content, 'mu-plugins'));
  const plugin = join(project, 'scripts/hosts/wordpress/livex-support.php');
  const lint = spawnSync(php, [...options, '-l', plugin], { encoding: 'utf8', windowsHide: true });
  assert(
    lint.status === 0,
    'PHP CLI and the SQLite test kit must be installed under the external runtime tree.'
  );
  await copyFile(plugin, join(content, 'mu-plugins/livex-support.php'));
  await writeFile(
    join(cwd, 'wp-config.php'),
    `<?php
 define('DB_NAME','fixture');
 define('DB_USER','fixture');
 define('DB_PASSWORD','');
 define('DB_HOST','localhost');
 define('DB_CHARSET','utf8mb4');
 define('DB_COLLATE','');
 define('WP_DEFAULT_THEME','twentytwentyfive');
 define('WP_HOME','${site}');
 define('WP_SITEURL','${site}');
 define('LIVEX_ORIGIN','${f.origin}');
 define('LIVEX_CHANNEL','${widget.token}');
 define('DISABLE_WP_CRON',true);
 define('DISALLOW_FILE_MODS',true);
 define('WP_HTTP_BLOCK_EXTERNAL',true);
 define('AUTOMATIC_UPDATER_DISABLED',true);
 define('WP_CACHE',false);
 define('WP_DEBUG',false);
 define('WP_ENVIRONMENT_TYPE','local');
 define('AUTH_KEY','${secret()}');
 define('AUTH_SALT','${secret()}');
 $table_prefix = 'wp_';
 if(!defined('ABSPATH'))define('ABSPATH',__DIR__.'/');
 function wp_mail(...$unused){return false;}
 function wp_new_blog_notification(...$unused){}
 require_once ABSPATH.'wp-settings.php';
 `
  );
  await writeFile(
    join(cwd, 'install-lab.php'),
    `<?php
 if(PHP_SAPI!=='cli')exit;
 $_SERVER['SERVER_PROTOCOL']='HTTP/1.1';
 $_SERVER['HTTP_HOST']='${host}';
 $_SERVER['REQUEST_URI']='/';
 $_SERVER['SERVER_NAME']='127.0.0.1';
 $_SERVER['REQUEST_METHOD']='GET';
 define('WP_INSTALLING', true);
 require 'wp-load.php';
 require_once ABSPATH.'wp-admin/includes/upgrade.php';
 $result=wp_install('山谷会展 · 帮助中心','lab-admin','demo@example.invalid',false,'',bin2hex(random_bytes(32)));
 wp_set_current_user($result['user_id']);
 $id=wp_insert_post(array('post_title'=>'会展服务','post_status'=>'publish','post_type'=>'page',
 'post_content'=>'<!-- wp:paragraph --><p>参观服务、集章和路线指引。输入问题即可向展馆顾问咨询。</p><!-- /wp:paragraph --><!-- wp:shortcode -->[livex_support search="yes"]<!-- /wp:shortcode -->'),true);
 if(is_wp_error($id))exit(1);
 update_option('page_on_front',$id);
 update_option('show_on_front','page');
 echo 'installer-ok';
 `
  );
  const args = { cwd, windowsHide: true, encoding: 'utf8', timeout: 80000 };
  const install = spawnSync(php, [...options, 'install-lab.php'], args);
  if (!install.stdout?.includes('installer-ok') || install.status !== 0) {
    const hint = (install.stdout || install.stderr || 'unknown')
      .replace(/[a-z0-9_-]{22,}/gi, '..')
      .slice(-750);
    throw Error('WordPress bootstrap failed ' + hint);
  }
  await writeFile(
    join(cwd, 'router.php'),
    `<?php
 $path=parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH);
 if($_SERVER['HTTP_HOST']!=='${host}'||$_SERVER['REQUEST_METHOD']!=='GET'){http_response_code(403);exit;}
 if(preg_match('#^/wp-(content|includes)/[a-zA-Z0-9/_-][a-zA-Z0-9./_-]*\\.(css|js|png|svg|woff2|webp)$#',$path)&&!str_contains($path,'..'))return false;
 if($path!=='/'){http_response_code(404);exit;}
 require 'index.php';
 `
  );
  const child = spawn(php, [...options, '-S', host, 'router.php'], {
    cwd,
    windowsHide: true,
    stdio: 'ignore',
  });
  try {
    await eventually(
      () =>
        fetch(site)
          .then((r) => r.ok)
          .catch(() => false),
      12
    );
    const wp = await page('wordpress', 1320, 890);
    await wp.route('**/*', (route) =>
      [site, f.origin].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.fulfill({ status: 204, body: '' })
    );
    await wp.goto(site);
    const details = await wp.evaluate(() => ({
      title: document.title,
      shortcode: !!document.getElementById('lx-help'),
      script: document.querySelectorAll('script[data-channel]').length,
      error: document.body.innerText.slice(0, 144).replace(/[a-z0-9_-]{20,}/gi, '..'),
    }));
    assert(details.shortcode && details.script === 1, JSON.stringify(details));
    const search = wp.getByRole('searchbox', { name: '搜索帮助中心' });
    await search.fill(title);
    await click(wp, '向顾问提问');
    await has(wp, /雪松树梢/);
    await noOverflow(wp, 'wordpress');
    await capture(wp, 'wordpress');
    await wp.evaluate(() =>
      document.querySelector('script[data-channel]').dispatchEvent(new Event('livex:destroy'))
    );
    assert.equal(await wp.locator('livex-support').count(), 0);
    assert.equal(await search.count(), 0);
    await wp.close();
    console.log(
      'WordPress 7.2 + SQLite: installed plugin, shortcode, allowed external origin, real search and reply, widget disposal passed.'
    );
  } finally {
    if (child.exitCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
  }
});
