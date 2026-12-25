"""Materials and model-space deformations for the original LAM guide."""

VERTEX = """
#version 330
in vec3 vertex;
in vec3 normal;
in vec3 pigment;
in vec2 detail;
in float material;
out vec3 pos;
out vec3 norm;
out vec3 albedo;
out vec2 flow;
flat out int mat;
uniform vec3 rotation;
uniform vec4 mouth;
uniform vec4 muscle;
uniform vec4 eyes;
uniform float breath;
uniform float nod;
mat3 rz(float a) {
    float s=sin(a), c=cos(a);
    return mat3(c,s,0,-s,c,0,0,0,1);
}
mat3 ry(float a) {
    float s=sin(a), c=cos(a);
    return mat3(c,0,-s,0,1,0,s,0,c);
}
mat3 rx(float a) {
    float s=sin(a), c=cos(a);
    return mat3(1,0,0,0,c,s,0,-s,c);
}
float oval(vec2 p,vec2 c,vec2 r){
    vec2 d=(p-c)/r;
    return exp(-dot(d,d));
}
void main() {
    mat=int(material+0.5);
    pos=vertex;
    flow=detail;
    vec3 world=pos;
    mat3 tilt=rz(rotation.z)*ry(rotation.y)*rx(rotation.x);
    norm=normal;
    if(mat==1) {
        float lower=(1.-smoothstep(-1.,-.45,pos.y))*smoothstep(-.51,.34,pos.z);
        vec2 q=vec2(abs(pos.x),pos.y);
        float cheek=oval(q,vec2(.414,-.343),vec2(.30,.16));
        float lips=oval(q,vec2(0.,-.626),vec2(.255,.147));
        float lid=mix(eyes.x,eyes.y,step(0.,pos.x));
        // Small sagittal retraction as the jaw rotates about the ears.
        world.y-=mouth.x*.086*lower;
        world.z-=mouth.x*.024*lower;
        world.x+=mouth.w*.047*lower;
        float front=smoothstep(.08,.47,pos.z);
        world.y+=front*cheek*(.038*muscle.x+.016*mouth.z);
        world.z+=front*(cheek*muscle.x*.049+mouth.y*.072*lips
                         -lid*.018*oval(q,vec2(.354,-.1),vec2(.172,.088)));
    }
    if(mat>=1 && mat<=5) {
        if(mat==2 || mat==4){
            float lag=(1.-smoothstep(-1.18,-.23,pos.y));
            world.x+=lag*(rotation.z*.45-.8*nod);
        }
        world=.915*(tilt*world);
        world.y+=.063;
        world.y+=nod;
        norm=tilt*normal;
    } else {
        float anchor=smoothstep(-2.15,-.92,pos.y);
        world.x+=(.07*rotation.y+.18*rotation.z)*anchor;
        world.y+=nod*.17*anchor+breath*pos.x*.08;
    }
    world.y+=breath*(mat>=6?.68:1.);
    albedo=pigment;
    gl_Position=vec4(world.x/1.6,(world.y+.515)/2.066667,-world.z*.35,1.);
}
"""

FRAGMENT = """
#version 330
in vec3 pos;
in vec3 norm;
in vec3 albedo;
in vec2 flow;
flat in int mat;
out vec4 color;
uniform vec4 mouth;
uniform vec4 muscle;
uniform vec4 eyes;
uniform vec2 brows;
uniform float makeup;
uniform vec4 features;
uniform vec3 rotation;
uniform float nod;
const vec3 ink=vec3(.105,.058,.072);
float sq(float a){return a*a;}
float oval(vec2 p,vec2 center,vec2 r) {
    vec2 d=(p-center)/r;
    return dot(d,d);
}
float mask(float dist){return 1.-smoothstep(-.004,.004,dist);}
float circle(vec2 p,float r){return mask(length(p)-r);}
float gauss(vec2 p,vec2 c,vec2 r){return exp(-oval(p,c,r));}
float hash(vec2 p) {
    vec3 v=fract(p.xyx*vec3(.1031,.1030,.0973));
    v+=dot(v,v.yzx+33.33);
    return fract((v.x+v.y)*v.z);
}
float grain(vec2 x) {
    vec2 p=floor(x), u=fract(x);
    u=u*u*(3.-2.*u);
    return mix(mix(hash(p),hash(p+vec2(1.,0.)),u.x),
               mix(hash(p+vec2(0.,1.)),hash(p+1.),u.x),u.y);
}
vec3 eye(vec3 c,vec2 q,float side) {
    vec2 e=q-vec2(.35,-.097);
    float lid=mix(eyes.x,eyes.y,step(0.,side));
    float u=e.x/.193;
    float arch=pow(max(0.,1.-u*u),.73);
    float base=.018*u+.001-.012*u*u;
    float lo=base-arch*(.071*features.x-.014*muscle.x-.008*mouth.z-.038*lid);
    float hi=mix(base+arch*(.089*features.x+.009*muscle.w+.01*u),lo,lid);
    float span=mask(abs(e.x)-.193);
    float shape=mask(max(lo-e.y,e.y-hi))*span*(1.-smoothstep(.92,.995,lid));
    float lengthwise=mask(abs(e.x)-.211);
    // Socket, tear trough and soft upper-lid crease.
    c*=1.-vec3(.074,.175,.159)*gauss(e,vec2(-.015,.089),vec2(.254,.118));
    c+=vec3(.051,.036,.022)*gauss(e,vec2(-.016,.159),vec2(.16,.05));
    c*=1.-vec3(.088,.138,.139)*gauss(e,vec2(.012,-.108),vec2(.173,.034));
    float crease=hi+mix(.041,.073,lid)*(arch+.16);
    c*=1.-vec3(.146,.248,.214)*exp(-sq((e.y-crease)/.011))*lengthwise*arch;
    c+=vec3(.055,.037,.028)*exp(-sq((e.y-hi-.024)/.014))*span*arch;
    c+=vec3(.057,.042,.038)*exp(-sq((e.y-lo+.018)/.009))*span*arch;
    vec3 sclera=mix(vec3(.54,.45,.45),vec3(.941,.917,.883),smoothstep(.0,.098,hi-e.y));
    sclera*=.77+.23*arch;
    sclera=mix(sclera,vec3(.68,.34,.3),smoothstep(.70,.975,-u));
    c=mix(c,sclera,shape);
    vec2 iris=e-vec2(-.013+eyes.z*side,.009+eyes.w);
    float r=length(iris);
    float ring=smoothstep(.042,.075,r)*(1.-smoothstep(.078,.096,r));
    float phi=atan(iris.y,iris.x+.00001);
    vec3 irisBase=mix(vec3(.495,.244,.132),vec3(.515,.372,.212),features.z);
    vec3 hazel=mix(irisBase,ink,smoothstep(-.077,.036,iris.y));
    hazel+=vec3(.063,.04,.012)*ring*sin(phi*25.+.64*sin(17.*phi));
    hazel=mix(hazel,vec3(.099,.058,.066),smoothstep(.076,.099,r));
    hazel=mix(hazel,vec3(.036,.022,.035),circle(iris,.05));
    hazel+=.13*gauss(iris,vec2(.01,-.063),vec2(.043,.012))*vec3(1.,.74,.4);
    hazel*=.63+.37*smoothstep(.0,.063,hi-e.y);
    hazel+=vec3(.112,.119,.134)*gauss(iris,vec2(-.034*side,.026),vec2(.061,.024));
    c=mix(c,hazel,circle(iris,.097)*shape);
    vec2 reflection=iris-vec2(-side*.031,.034);
    c=mix(c,vec3(1.,.996,.953),shape*circle(reflection,.0165));
    c+=vec3(.19,.22,.23)*gauss(reflection,vec2(0.),vec2(.029))*shape;
    c=mix(c,vec3(.962,.926,.878),shape*circle(iris-vec2(side*.043,-.032),.0068)*.85);
    float wet=mask(abs(e.y-lo-.005)-.004)*shape*arch;
    c=mix(c,vec3(.96,.831,.736),wet*.28);
    c=mix(c,vec3(.53,.232,.191),mask(abs(e.y-lo)-.004)*span*.33);
    float liner=mask(abs(e.y-hi)-mix(.004,.013,smoothstep(-.16,.148,e.x)))*span;
    float tip=mask(abs(e.y-.003-(e.x-.191)*.52)-(.012-.22*(e.x-.19)))*mask(.174-e.x)*mask(e.x-.237);
    c=mix(c,ink,max(liner*(.67+.33*makeup),tip*makeup));
    float lash=mask(abs(e.y-hi-.014)-.011)*span*smoothstep(.075,.178,e.x);
    c=mix(c,ink,lash*(.35+.24*sin(318.*(e.x-e.y*.22)))*makeup);
    // Individual tapered brows rise independently.
    float lift=mix(brows.x,brows.y,step(0.,side));
    vec2 b=q-vec2(.36,.137+lift);
    float arc=.042-1.046*sq(b.x-.043)+(.98*features.y-.061)*b.x;
    float v=b.y-arc;
    float brow=mix(.044,.028,makeup)*pow(max(0.,1.-sq(b.x/.221)),.55)*(1.-1.16*b.x);
    float fibre=grain(vec2(130.*(b.x-v*(.65+2.*b.x)),17.*v));
    float pigment=.71+.257*fibre-.26*smoothstep(.114,.221,-b.x);
    float taper=1.-smoothstep(-.009,.007,abs(v)-brow+.006*(fibre-.52));
    c=mix(c,vec3(.149,.076,.072),taper*mask(abs(b.x)-.221)*pigment);
    return c;
}

vec3 lips(vec3 c,vec2 p) {
    // Mouth landmarks follow jawOpen, lip seal, rounded vowels and lateral stretch.
    vec2 m=p-vec2(mouth.w*.046,-.625);
    float w=.237+mouth.z*.064-mouth.y*.084;
    float x=abs(m.x)/w;
    float k=pow(max(0.,1.-x*x),.76);
    float curve=(.042+.036*mouth.z-.022*mouth.y-.017*muscle.w)*x*x+
                .007*m.x/w*muscle.y;
    float high=curve+k*(mouth.x*.051+.001);
    float low=curve-k*(.152*mouth.x+.001);
    float top=high+k*features.w*(.038+.018*exp(-sq((x-.336)*5.))-.009*muscle.z);
    float bottom=low-k*features.w*(.057-.013*muscle.z);
    float lip=mask(max(bottom-m.y,m.y-top))*mask(x*w-w);
    float fullness=max(.001,high-low);
    c*=1.-vec3(.158,.194,.211)*gauss(m,vec2(0.,low-.078),vec2(.157,.036));
    c+=vec3(.085,.063,.043)*gauss(m,vec2(.0,high+.052),vec2(.161,.017));
    vec3 rose=mix(c*vec3(.91,.622,.612),vec3(.76,.209,.246),.47*makeup);
    vec3 lipstick=mix(rose*1.074,rose*vec3(.72,.63,.63),smoothstep(low-.023,high+.024,m.y));
    lipstick*=1.-.138*smoothstep(.59,1.,x);
    lipstick+=vec3(.136,.095,.082)*gauss(m,vec2(-.034,low-.03),vec2(.109,.016));
    lipstick+=.044*gauss(m,vec2(.03,low-.026),vec2(.074,.005));
    lipstick+=.019*(grain(m*vec2(203.,36.))-.5);
    c=mix(c,lipstick,lip*(.93+.07*k));
    float inside=mask(max(low-m.y,m.y-high))*mask(x*w-w);
    float tongue=mask(m.y-low-(.031+.009*mouth.x)+.87*sq(m.x));
    vec3 tongueTint=mix(vec3(.43,.105,.134),vec3(.647,.217,.248),smoothstep(0.,.059,low+.072-m.y));
    vec3 interior=mix(vec3(.139,.027,.055),tongueTint,tongue*.82);
    float toothLine=.036-.247*sq(m.x)-.0038*pow(abs(cos(m.x*40.+1.57)),12.);
    float tooth=mask(high-m.y-toothLine)*smoothstep(.016,.048,fullness);
    vec3 ivory=vec3(.987,.952,.897)*(.778+.211*smoothstep(0.,.031,high-m.y));
    ivory*=1.-.169*smoothstep(.16,.86,x)-.049*pow(abs(sin(40.*m.x)),18.);
    interior=mix(interior,ivory,tooth);
    interior*=1.-.47*smoothstep(.52,1.,x);
    c=mix(c,interior,inside);
    c=mix(c,vec3(.33,.07,.095),mask(abs(m.y-high)-.004)*mask(x*w-w)*.64);
    c=mix(c,vec3(.398,.126,.123),.35*gauss(vec2(abs(m.x),m.y),vec2(w,.03),vec2(.024,.022)));
    return c;
}
vec3 face(vec3 c,vec2 p) {
    float side=sign(p.x);
    vec2 q=vec2(abs(p.x),p.y);
    c*=1.-vec3(.103,.167,.172)*smoothstep(.59,.935,q.x);
    c*=1.-vec3(.068,.118,.14)*gauss(q,vec2(.19,.575),vec2(.69,.163));
    c=mix(c,vec3(.962,.383,.356),mix(.058,.193,makeup)*gauss(q,vec2(.46,-.306),vec2(.20,.137)));
    c=mix(c,vec3(.828,.393,.329),.18*gauss(q,vec2(.019,-.389),vec2(.133,.07)));
    c*=1.-vec3(.081,.128,.119)*gauss(q,vec2(.02,-.442),vec2(.11,.032));
    vec2 nose=vec2(q.x,q.y-.18*(q.x-.071));
    c=mix(c,vec3(.216,.054,.05),.53*gauss(nose,vec2(.074,-.412),vec2(.031,.014)));
    c*=1.-.083*gauss(nose,vec2(.139,-.39),vec2(.018,.033));
    c+=vec3(.069,.048,.042)*gauss(nose,vec2(.107,-.373),vec2(.022,.022));
    c+=vec3(.059,.044,.033)*gauss(q,vec2(.0,-.421),vec2(.024,.02));
    c+=vec3(.093,.09,.081)*gauss(p,vec2(-.009,-.348),vec2(.043,.024));
    c+=vec3(.035,.027,.021)*gauss(p,vec2(-.023,-.238),vec2(.034,.126));
    c+=vec3(.048,.035,.026)*gauss(q,vec2(.041,-.503),vec2(.015,.047));
    c*=1.-.083*gauss(q,vec2(.0,-.505),vec2(.029,.044));
    // Smile folds follow cheek lift rather than a fixed line on the face.
    float fold=.161-.442*(p.y+.418)-1.57*sq(p.y+.507);
    float smile=smoothstep(.04,.52,muscle.x+mouth.z);
    float cheek=gauss(q,vec2(fold,-.504),vec2(.018,.103));
    c*=1.-vec3(.074,.091,.093)*(.27+.73*smile)*cheek;
    c+=.014*(grain(p*131.)-.5)+.013*(grain(p*49.)-.5);
    if(q.x<.68 && q.y>-.304 && q.y<.39)c=eye(c,q,side);
    if(q.x<.395 && q.y<-.449 && q.y>-.999)c=lips(c,p);
    return c;
}
void main() {
    vec3 n=normalize(norm);
    vec3 light=normalize(vec3(-.52,.63,1.02));
    float d=max(dot(n,light),-.37);
    float edge=pow(1.-clamp(n.z,0.,1.),3.);
    float spec=max(0.,dot(normalize(light+vec3(0.,0.,1.)),n));
    vec3 c=albedo*(vec3(.652,.601,.625)+vec3(.433,.462,.44)*d);
    float rim=pow(max(0.,dot(normalize(vec3(.91,.43,.04)),n)),4.);
    c+=vec3(.222,.30,.38)*edge*(.34+.56*smoothstep(-.54,.52,n.x));
    if(mat==1) {
        c+=vec3(.049,.041,.036)*pow(spec,22.);
        c+=vec3(.085,.079,.073)*rim;
        c*=1.-.13*smoothstep(.22,.82,pos.y);
        c*=1.-.069*(1.-smoothstep(-1.11,-.62,pos.y));
        // Wrap the diffuse key at the jaw. A soft shoulder preserves
        // highlights on lighter pigments without blowing out the red plane.
        vec3 fill=vec3(.065,.03,.021)*(1.-smoothstep(-.28,.19,d));
        c+=fill*albedo;
        c*=1.-.061*gauss(pos.xy,vec2(.0,.707),vec2(.782,.269));
        if(pos.z>0.) {
            c=face(c,pos.xy);
            c*=1.-flow.x*vec3(.128,.178,.192)-flow.y*vec3(.082,.116,.121);
        }
        vec3 headroom=max(c-.896,vec3(0.));
        c=min(c,vec3(.896))+.103*headroom/(headroom+.103);
    } else if(mat==2) {
        // Tangent-space bands and tapered strands run along each lock's
        // own curve. The highlights travel with the normal, the fibres do not.
        float f=flow.x+.024*sin(4.*flow.y+2.8*flow.x)+.008*sin(flow.y*7.4+9.*flow.x);
        float strand=grain(vec2(f*109.,flow.y*3.1));
        float band=grain(vec2(f*24.,flow.y*1.6));
        float satin=pow(max(0.,dot(normalize(vec3(-.32,.395,1.)),n)),8.);
        float sheen=pow(max(0.,dot(normalize(vec3(.56,.46,1.)),n)),19.);
        float fibre=.52+.54*band+.4*strand;
        c*=.73+.28*band+.24*strand;
        c+=vec3(.118,.109,.107)*satin*fibre;
        c+=vec3(.145,.12,.104)*pow(spec,29.)*fibre;
        c+=vec3(.059,.078,.117)*sheen*fibre;
        c+=vec3(.113,.155,.199)*rim*fibre;
        c+=vec3(.043,.044,.071)*smoothstep(.0,1.,pos.y);
    } else if(mat==4 || mat==8) {
        c+=vec3(.83,.73,.43)*pow(spec,26.)+.155*pow(edge,.7);
        c*=.75+.25*smoothstep(-.18,.38,n.y);
    } else if(mat==6) {
        // Cast the jaw shadow onto the neck. Follow the head and the
        // speaking mandible, with a softer penumbra away from the chin.
        float cx=pos.x-.48*rotation.y-.69*rotation.z;
        float h=pos.y-nod+.37*rotation.x+.071*mouth.x-.78*cx*cx+.17*cx;
        float shadow=smoothstep(-1.34,-1.013,h);
        c*=1.-vec3(.388,.473,.492)*shadow;
        c*=1.-.173*(1.-smoothstep(-1.467,-1.253,pos.y));
        c+=vec3(.056,.034,.026)*(1.-shadow)*pow(spec,9.);
    } else if(mat==7 || mat==9) {
        // Woven twill and piping. Subpixel texture attenuates at grazing angles.
        float twill=.5+.5*sin((pos.x-pos.y)*177.);
        c*=.955+.026*twill+.038*(grain(pos.xy*97.)-.5);
        float under=gauss(pos.xy,vec2(.07,-1.347),vec2(.57,.307));
        c*=1.-.199*under;
        c*=.93+.07*smoothstep(-2.63,-1.69,pos.y);
        c+=vec3(.036,.051,.074)*pow(spec,9.);
        c+=vec3(.105,.136,.189)*rim;
        if(mat==9)c+=vec3(.12,.119,.104)*pow(spec,14.);
        vec3 headroom=max(c-.88,vec3(0.));
        c=min(c,vec3(.88))+.117*headroom/(headroom+.117);
    } else {
        c+=vec3(.066,.067,.082)*pow(spec,16.);
    }
    color=vec4(c,1.);
}
"""
