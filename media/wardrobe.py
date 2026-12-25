"""Parametric meshes for the original LiveX demo guides, all in model space."""
import json
import math
import re
from pathlib import Path
import numpy as np

GUIDES = {row['id']: row for row in json.loads(Path(__file__).with_name("guides.json").read_text("utf8"))}
DEFAULT = "lan"


class Look:
    """One request or call owns this set of pigments. No photo data enters GL."""
    def __init__(self, value):
        colors = {"hair", "jacket", "trim", "accent"}
        if (not isinstance(value, dict) or set(value) != colors | {"base", "uniform", "glasses"}
                or not all(isinstance(s, str) for s in value.values())
                or value["base"] not in GUIDES
                or value["uniform"] not in ("scarf", "headset", "crew", "tie", "knit")
                or value["glasses"] not in ("ink", "gold", "none")
                or any(not re.fullmatch(r"#[0-9a-f]{6}", value[k]) for k in colors)):
            raise ValueError("Invalid guide")
        self.base = value["base"]
        self.settings = {k: v[1:] if k in colors else v for k, v in value.items() if k != "base"}


def blend(c, target, amount):
    return bytes(round(a + (b-a) * amount) for a, b in zip(bytes.fromhex(c), bytes.fromhex(target))).hex()


def swept_hair(g, grid):
    """Two continuous swept surfaces with a part and tapered locks at the temple."""
    hair = g["hair"]
    part = .28 if g["cut"] == "classic" else .203
    for sign in (-1, 1):
        root, row = np.meshgrid(np.linspace(0., 1., 97), np.linspace(0., 1., 53))
        arc = 1.84-sign*part
        angle = part+sign*arc*root
        hairline = .616-.604*root**1.42 + .076*np.sin(5.38*root)
        hairline -= (.177 if sign == -1 else .056)*np.sin(np.pi*root)
        hairline += .021*np.sin(11.*root)*np.sin(np.pi*root)
        # The front is tucked into the temple and turns up across the crown.
        phi = hairline + row*(1.84-hairline)
        th = angle + sign*.133*np.sin(row*np.pi)*np.sin(root*np.pi)
        edge = (1.-np.exp(-row*48.))**.47
        crown = 1.-np.exp(-root*26.)
        ridge = np.sin(12.*(phi-hairline+.144*root))
        swell = np.sin(np.pi*row)**.55
        volume = (.937+.112*edge+.016*ridge*swell-.028*(1.-crown))*(1.-.04*root**4)
        x = np.sin(th)*np.cos(phi)*volume
        y = np.sin(phi)*(1.142+.211*edge + .044*swell*ridge-.04*(1.-crown))
        z = 1.03*volume*np.cos(th)*np.cos(phi)+.04*edge-.12*row
        pos = np.stack([x,y,z],axis=-1)
        flow = np.stack([phi-hairline+.18*root+.082*root**3, sign*root*1.21],axis=-1)
        grid(pos[:, ::sign], hair, 2, flow[:, ::sign])
        # Thin tapered curves following the same part, with irregular ends.
        for i in range(4):
            t, w = np.meshgrid(np.linspace(0.,1.,46), np.linspace(-1.,1.,7))
            th = part+sign*(.23+arc*(.56+.054*i)*t)
            r = np.minimum(1., np.abs(th-part)/arc)
            low = .616-.604*r**1.42+.07*np.sin(5.38*r)
            low -= (.177 if sign < 0 else .056)*np.sin(np.pi*r)
            phi = low + .109*(1.-t)-.011-.038*np.sin(np.pi*t)**2-.008*i
            phi += w*(.01+.006*i)*np.sin(np.pi*t)**.54
            bump = .017*(1.-w*w)
            xyz = np.stack([(1.+bump)*np.sin(th)*np.cos(phi),
                            (1.139+bump)*np.sin(phi),
                            (.992+bump)*np.cos(th)*np.cos(phi)+.023],axis=-1)
            uv = np.stack([w*.012, t],axis=-1)
            grid(xyz[:,::sign], blend(hair,'855443',.067*i), 2, uv[:,::sign])


def hairstyle(g, ball, grid):
    cut, hair, accent = g['cut'], g['hair'], g['accent']
    sides = (-1, 1)
    ball((0., .12, -.34), (1.025, 1.167, .939), hair, 2, resolution=44)
    if cut == 'classic':
        ball((.54, -.55, -.72), (.645, .57, .49), hair, 2, -.12)
        swept_hair(g, grid)
    if cut in ('cap', 'crop'):
        ball((0., .884, .254), (.734 if cut=='cap' else .813, .352, .431), hair, 2, resolution=44)
        if cut == 'cap':
            ball((0., .808, -.122), (1.1, .616, 1.005), g['trim'], 5, resolution=42)
            ball((0., .585, .553), (1.07, .121, .882), g['jacket'], 5, .018, resolution=42)
            ball((0., 1.418, -.175), (.117, .049, .112), accent, 4)
            ball((0., 1.025, .862), (.144, .138, .042), accent, 5)
            ball((0., 1.025, .899), (.079, .075, .021), g['jacket'], 5)
        else:
            for i in range(7):
                x = (i-3)*.208
                ball((x, .85-.21*x*x, .42-.3*x*x), (.234, .32, .32), hair, 2, .39)
    if cut in ('bob', 'fringe', 'wave'):
        for s in sides:
            ball((s*.76, -.04, -.26), (.378, 1.122, .561), hair, 2, s*.076, resolution=40)
            ball((s*.91, -.39, .148), (.204, .856, .244), hair, 2, s*.147)
        if cut == 'fringe':
            for i in range(5):
                x = (i-2)*.32
                ball((x, .801-.12*x*x+.022*math.sin(i*2), .39-.36*x*x), (.41, .443, .391), hair, 2, .14+x*.13)
            for i in (0, 1):
                ball((.88, .34-i*.098, .582), (.158, .022, .029), accent, 4, .24)
        else:
            ball((-.339, .834, .298), (.824, .386, .501), hair, 2, .48, resolution=46)
            ball((.601, .759, .258), (.423, .598, .44), hair, 2, .472, resolution=46)
            if cut == 'wave':
                for s in sides:
                    for i in range(5):
                        ball((s*(.951+.036*math.sin(i*2)), .16-i*.355, .206-.055*i),
                             (.233, .42, .312), hair, 2, s*(.27 if i%2 else -.27))
                ball((-.78, .32, .52), (.138, .089, .05), accent, 4, .53)
    if cut in ('bun', 'braid', 'part', 'sweep'):
        if cut in ('part', 'braid'):
            for s in sides:
                ball((s*.487, .853, .311), (.563, .343, .456), hair, 2, -s*.63, resolution=42)
        else:
            ball((.232, .934, .308), (.813, .383, .492), hair, 2, -.383, resolution=44)
            ball((-.64, .785, .337), (.362, .53, .358), hair, 2, -.556)
        if cut=='sweep':
            ball((-.341, 1.097, .258), (.644, .291, .427), hair, 2, .198, resolution=44)
        if cut=='bun':
            ball((0., 1.169, -.322), (.591, .335, .546), hair, 2, resolution=38)
            ball((0., 1.224, .091), (.615, .058, .206), accent, 4)
            ball((.75, .493, .498), (.174, .044, .065), accent, 4, -.53)
        if cut=='braid':
            for s in sides:
                for i in range(8):
                    radius=.19-.011*i
                    ball((s*(.98+.04*math.sin(3*i)), -.26-i*.18, -.34),
                         (radius, .183, radius), accent if i==6 else hair, 2)
    if cut=='curls':
        for i in range(17):
            theta=-.58+i*(math.pi+1.16)/16
            x,y=math.cos(theta), math.sin(theta)
            size=.287+.029*math.cos(i*3.8)
            ball((1.01*x,1.13*y,-.151),(size,size*1.073,size),hair,2)
        for i in range(7):
            x=(i-3)*.249
            ball((x,.923-.42*x*x,.378-.33*x*x),(.334,.365,.422),hair,2)
    if cut=='spikes':
        for i in range(5):
            x=(i-2)*.298
            ball((x,.892-.33*x*x,.241-.295*x*x),(.425,.47+.052*math.sin(i*4),.49),
                 hair,2,.49-x*.441)
        ball((-.39,1.042,.419),(.605,.249,.326),hair,2,.36)
    for s in sides:
        if cut == "classic":
            ball((s*.889, .208, .036), (.119, .403, .285), hair, 2, s*.154)
        else:
            ball((s*.901, .37, .073), (.142, .486 if cut=='cap' else .56, .35), hair, 2, s*.161)
        ball((s*.9, -.231, -.026), (.164, .265, .144), blend(g['skin'],'ae4c2e',.21), 3, -s*.254)
        ball((s*.92, -.24, .099), (.076, .145, .046), blend(g['skin'],'a43f2e',.39), 3, -s*.28)
        if g['makeup']>.4:
            ball((s*.942, -.465, .208), (.066, .068, .055), 'efc880' if cut=='classic' else accent, 4)
        if cut == 'classic':
            ball((s*.942,-.559,.191),(.032,.078,.047),'e6bf96',4)
            ball((s*.942,-.614,.224),(.061,.079,.067),'e6fcfc',5)
        if g['uniform']=='headset':
            ball((s*1.038,-.185,.091),(.188,.313,.245),g['jacket'],5)
            ball((s*1.091,-.185,.15),(.149,.246,.231),accent,5)
    if g['uniform']=='headset':
        ball((.712,-.436,.585),(.354,.026,.04),'283346',5,.443)
        ball((.422,-.571,.764),(.107,.079,.069),'283346',5)
    if g['glasses']!='none':
        thick=g['glasses']=='ink'
        color='332b3c' if thick else 'edb35b'
        for s in sides:
            a,b=np.meshgrid(np.linspace(-math.pi,math.pi,67),np.linspace(-math.pi,math.pi,13))
            tube=.028 if thick else .017
            u,v=np.cos(a),np.sin(a)
            if thick:
                u=np.sign(u)*np.power(np.abs(u),.77)
                v=np.sign(v)*np.power(np.abs(v),.77)
            x=s*.376+(.313+tube*np.cos(b))*u
            y=-.098+((.215 if thick else .271)+tube*np.cos(b))*v
            z=.923-.35*x*x+tube*np.sin(b)
            grid(np.stack([x,y,z],axis=-1),color,5 if thick else 4)
            ball((s*.775,-.043,.606),(.139,tube,.092),color,5)
        ball((0.,-.05,.918),(.078,.023,.036),color,5)


def outfit(g, ball, grid):
    """Pattern-cut layers above a shaped shoulder and chest, in world units."""
    jacket, trim, accent = g['jacket'], g['trim'], g['accent']
    kind = g['uniform']
    skin = blend(g['skin'], '88362c', .119)
    sides = (-1, 1)
    theta, t = np.meshgrid(np.linspace(-math.pi, math.pi, 69), np.linspace(0., 1., 25))
    radius = .345+.169*(1.-t)**3-.042*np.sin(t*math.pi)
    # A small muscle ridge runs obliquely from each ear to the clavicle.
    ridge = np.exp(-((np.abs(theta)-.19-1.06*t)/.24)**2)
    neck_z = -.168+(.376+.112*(1.-t)**2)*np.cos(theta)
    grid(np.stack([radius*np.sin(theta), -1.56+.982*t,
                   neck_z+.013*ridge*np.sin(math.pi*t)], axis=-1), skin, 6)

    def surface(x, y, lift, color, material=7):
        z = (.632-.096*x*x-.215*(y+2.532)**2
             -.129*np.maximum(0., np.abs(x)-1.23)**1.5)
        pos = np.stack([x, y, z+lift], axis=-1)
        if np.cross(pos[0, -1]-pos[0, 0], pos[-1, 0]-pos[0, 0])[2] < 0.:
            pos = pos[:, ::-1]
        grid(pos, color, material)

    u, v = np.meshgrid(np.linspace(-1., 1., 101), np.linspace(0., 1., 46))
    x = u*(1.767-.057*v**3)
    a = np.abs(x)
    neck = -1.263 - .198*np.tanh(2.6*a) - .142*x**2 - 1.23*np.maximum(a-1.28, 0.)**2
    if kind in ('crew','headset','knit'):
        neck = np.minimum(neck, -1.502+.277*x**2)
    y = -2.842 + v*(neck+2.842)
    shape = (-.075*v**9-.065*np.exp(-((a-1.261-.121*(y+2.14))/.051)**2)
             -.046*np.exp(-((a-.822+.35*(y+2.23))/.137)**2)
             +.018*np.sin(22*a+5*y)*np.exp(-((a-1.32)/.25)**2))
    surface(x, y, shape, jacket)
    u, v = np.meshgrid(np.linspace(0., 1., 13), np.linspace(0., 1., 31))

    def panel(left, right, color, lift, roundness=.02, mat=7):
        # Arbitrary tapered fabric pieces. Every corner lands on the bust.
        def path(points):
            return [np.interp(v, np.linspace(0., 1., len(points)), axis) for axis in zip(*points)]
        x1, y1 = path(left)
        x2, y2 = path(right)
        x, y = x1+(x2-x1)*u, y1+(y2-y1)*u
        surface(x, y, lift + roundness*np.sin(np.pi*u), color, mat)

    def collar(c, height, upper, lower, top, bottom):
        width = lower + t*(upper-lower)
        x = width*np.sin(theta)
        y = bottom+(top-bottom)*t-height*np.cos(theta)
        z = -.011+.137*np.cos(theta)+.452*np.cos(theta)*(1.-.35*t)+.018*np.sin(t*14.)
        grid(np.stack([x, y, z], axis=-1), c, 7)

    if kind in ('crew', 'knit', 'headset'):
        high = kind == 'knit'
        upper = -1.107 if high else -1.236
        collar(trim, .142, .404, .566, upper, -1.41)
        collar(accent, .142, .407, .431, upper+.009, upper-.022)
        for s in sides:
            line = [(s*.54, -1.443), (s*1.01, -1.633), (s*1.418, -1.873), (s*1.518, -2.689)]
            panel(line, [(x+s*.114, y-.02) for x, y in line], trim, .026, .009)
            panel(line, [(x+s*.016, y-.003) for x, y in line], accent, .051, .001)
        badge = [( .593, -2.011), (.746,-1.964), (.892,-2.011)]
        panel(badge, [(x,y-.044) for x,y in badge], accent, .041, .006)
        panel([(x,y-.079) for x,y in badge], [(x,y-.101) for x,y in badge], trim, .037, .003)
        return

    # Shirt placket, separate collar points, lapels, notch and a narrow piping.
    panel([(-.064,-2.64),(-.427,-1.54),(-.35,-1.259)],
          [(.064,-2.64),(.427,-1.54),(.35,-1.259)], 'e3ecf4', .049)
    for s in sides:
        def edge(points):
            return [(s*x, y) for x, y in points]
        outer = edge([(.204,-2.716),(.785,-1.762),(.641,-1.685),(.739,-1.601),(.388,-1.317)])
        inner = edge([(.0,-2.69),(.241,-2.088),(.285,-1.96),(.33,-1.812),(.34,-1.311)])
        panel(inner, outer, trim, .086, .039)
        panel(inner, [(x+s*.013,y-.005) for x,y in inner],
              'e2b366' if kind=='scarf' else blend(trim, 'ffffff', .34), .115, .002, 8)
        panel(edge([(.291,-1.833),(.065,-1.463),(.18,-1.297)]),
              edge([(.294,-1.832),(.461,-1.486),(.352,-1.193)]), 'f8f9fa', .154, .044)
    if kind == 'tie':
        panel([(-.162,-2.651),(-.066,-1.64)],[(.162,-2.651),(.066,-1.64)],accent,.202,.043,9)
        panel([(-.071,-1.679),(-.158,-1.534),(-.106,-1.443)],
              [(.071,-1.679),(.158,-1.534),(.106,-1.443)],accent,.233,.039,9)
    else:
        # Scarf tails cross the shirt. The knot throws a dark fold over each.
        shade = blend(accent, '00273a', .393)
        for s in sides:
            p = edge([(.096,-2.068),(.034,-1.817),(-.089,-1.527)])
            panel(p, edge([(.33,-2.198),(.183,-1.88),(.137,-1.561)]),
                  shade if s < 0 else accent, .225+s*.009, .056, 9)
            panel(edge([(.023,-1.653),(.126,-1.499),(.35,-1.357)]),
                  edge([(.052,-1.749),(.311,-1.536),(.363,-1.324)]),
                  accent if s < 0 else shade, .216, .068, 9)
        ball((0.,-1.586,.751),(.167,.127,.105),accent,9,-.197)
        ball((.038,-1.591,.848),(.04,.041,.018),'ebc476',8)
    # Pinned metal wings on the outer panel.
    for i in range(3):
        x, y = .81, -1.963-i*.046
        panel([(x,y),(x+.30-i*.061,y+.057)],[(x+.021,y-.039),(x+.301-i*.061,y+.057)],
              'e8be76' if kind=='scarf' else 'e3e7ef',.092,.011,8)
