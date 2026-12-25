// Browser implementation of the project's original Lan preset. The full
// renderer lives in media/{rig,wardrobe}.py. Generate parametric surfaces
// on demand, without shipping a mesh, a reference photo or inference weights.
type Point = [number,number,number,number?,number?];
type V3 = [number, number, number];
type V2 = [number, number];
type Sample = (u:number, v:number) => Point;
const { sin, cos, exp, PI, abs, min, max, round, hypot, tanh }=Math;
const color=(hex:string)=>[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255);
const mix=(a:string,b:string,k:number)=>color(a).map((v,i)=>round(255*(v*(1-k)+color(b)[i]*k)).toString(16).padStart(2,'0')).join('');
const sq=(n:number)=>n*n;
const ease=(t:number)=>{t=min(max(t,0),1);return t*t*(3-2*t);};
function head(x:number,y:number,z:number):V3 {
  const chin=ease((-y-.47)/.56);
  x*=1+.025*y-.195*max(0,-y)**1.25-.048*sq(chin)+.012*exp(-sq((y+.32)/.17));
  const bump=(a:number,b:number,w:number,h:number)=>exp(-sq((abs(x)-a)/w)-sq((y-b)/h));
  const relief=.053*1.08*bump(.456,-.267,.291,.145)-.024*bump(.49,-.474,.183,.178)
    -.077*bump(.372,-.069,.213,.125)+.038*bump(.358,-.084,.121,.072)+.036*bump(.36,.075,.255,.082)
    +.106*bump(0,-.184,.096*.97,.202)+.118*bump(0,-.312,.106*.97,.087)+.045*bump(.111,-.342,.061*.97,.047)
    -.049*bump(0,-.392,.094,.043)+.070*bump(0,-.55,.274,.159)+.017*bump(.082,-.524,.12,.027)
    +.025*bump(0,-.592,.154,.028)-.021*bump(0,-.657,.17,.04)+.068*bump(0,-.761,.245,.126);
  return [x,y,z+ease(z/.26)*relief+.45*chin*(1-.75*max(z,0))];
}

// Soft self-shadow from the hair. Orthographic depth projections are
// calculated once in head space, never from a camera or a screen readback.
function shadow(points: Point[], hair: Point[], width:number) {
  const strengths=new Float32Array(points.length*2);
  const tile=(v:number)=>max(0,min(255,round(v)));
  for(const [lx,ly,channel] of [[-.46,.59,0],[-.22,.34,0],[.06,.16,1]]){
    const project=([x,y,z]:Point)=>tile(126+80*(x-lx*z))+256*tile(139+80*(y-ly*z));
    const depth=new Float32Array(65536).fill(-2);
    for(const p of hair)if(p[2]>0){
      const i=project(p);
      if(depth[i]>=p[2])continue;
      for(let y=-3;y<=3;y++)for(let x=-3;x<=3;x++){
        const a=i+x+y*256;
        if(a>=0&&a<depth.length)depth[a]=max(depth[a],p[2]);
      }
    }
    points.forEach((p,i)=>{
      const gap=depth[project(p)]-p[2];
      strengths[2*i+channel]+=min(1,max(0,(gap-.012)*20))*(channel?1:.5);
    });
  }
  const blurred=new Float32Array(strengths.length);
  const taps=Array.from({length:9},(_,i)=>exp(-sq((i-4)/1.85)*.5)), weight=taps.reduce((a,b)=>a+b);
  for(const step of [2,width*2]){
    for(let i=0;i<strengths.length;i++){
      let sum=0;
      for(let k=-4;k<=4;k++)sum+=(strengths[i+k*step]||0)*taps[k+4];
      blurred[i]=sum/weight;
    }
    strengths.set(blurred);
  }
  points.forEach((p,i)=>{p[3]=p[2]>0?strengths[i*2]:0;p[4]=p[2]>0?strengths[i*2+1]:0;});
}

export function lanGeometry(){
  const vertices:number[]=[], indices:number[]=[], occluders:Point[]=[];
  const skin='ffccb1', hair='261a27', jacket='102c49', trim='174574', accent='2ac5c8';
  // Position / normal / pigment / material / flow form a 48-byte stride.
  function grid(w:number,h:number,hex:string,mat:number,fn:Sample){
    const base=vertices.length/12, rgb=color(hex);
    const pts:Point[]=[];
    for(let j=0;j<h;j++)for(let i=0;i<w;i++)pts.push(fn(i/(w-1),j/(h-1)));
    if(mat===1)shadow(pts,occluders,w);
    if(mat===2||mat===4||mat===5)for(const p of pts)occluders.push(p);
    for(let j=0;j<h;j++)for(let i=0;i<w;i++){
      const n=j*w+i;
      const mid=max(1,min(h-2,j))*w+i;
      const a=pts[mid-(i?1:0)], b=pts[mid+(i<w-1?1:0)], c=pts[mid-w], d=pts[mid+w];
      const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2],ex=d[0]-c[0],ey=d[1]-c[1],ez=d[2]-c[2];
      const nx=dy*ez-dz*ey, ny=dz*ex-dx*ez, nz=dx*ey-dy*ex;
      const length=max(1e-8,hypot(nx,ny,nz));
      const [x,y,z,u=x,v=y]=pts[n];
      vertices.push(x,y,z,nx/length,ny/length,nz/length,rgb[0],rgb[1],rgb[2],mat,u,v);
      const k=base+n;
      if(i<w-1&&j<h-1)indices.push(k,k+1,k+w,k+w,k+1,k+w+1);
    }
  }
  function ball(center:V3,r:V3,hex:string,mat:number,roll=0,res=18){
    grid(res*2+1,res+1,hex,mat,(u,v)=>{
      const a=(2*u-1)*PI, p=(v-.5)*PI;
      let x=sin(a)*cos(p),y=sin(p),z=cos(a)*cos(p);
      if(mat===1)[x,y,z]=head(x,y,z);
      x*=r[0];y*=r[1];z*=r[2];
      const pos:Point=[center[0]+x*cos(roll)-y*sin(roll),center[1]+y*cos(roll)+x*sin(roll),center[2]+z];
      if(mat===2){
        const [long,cross]=r[0]>r[1]?[x,y]:[y,x];
        pos.push(cross-.39*z+.17*sq(long),long);
      }
      return pos;
    });
  }
  ball([0,.12,-.34],[1.025,1.167,.939],hair,2,0,36);
  ball([.54,-.55,-.72],[.645,.57,.49],hair,2,-.12);
  for(const s of [-1,1]){
    const part=.28,arc=1.84-s*part;
    const low=(r:number,layer:number)=>.616-.604*r**1.42+layer*sin(5.38*r)-(s<0?.177:.056)*sin(PI*r);
    grid(77,45,hair,2,(u,v)=>{
      const r=s<0?1-u:u, line=low(r,.076)+.021*sin(11*r)*sin(PI*r);
      const a=part+s*arc*r+s*.133*sin(v*PI)*sin(r*PI),p=line+v*(1.84-line);
      const edge=(1-exp(-v*48))**.47, crown=exp(-r*26);
      const ridge=sin(12*(p-line+.144*r))*sin(PI*v)**.55;
      const volume=(.937+.112*edge+.016*ridge-.028*crown)*(1-.04*r**4);
      return [sin(a)*cos(p)*volume,sin(p)*(1.142+.211*edge+.044*ridge-.04*crown),
        1.03*volume*cos(a)*cos(p)+.04*edge-.12*v,p-line+.18*r+.082*r**3,s*r*1.21];
    });
    for(let i=0;i<4;i++)grid(37,7,mix(hair,'855443',.067*i),2,(u,v)=>{
      const t=s<0?1-u:u,w=2*v-1,a=part+s*(.23+arc*(.56+.054*i)*t);
      const p=low(min(1,abs(a-part)/arc),.07)+.109*(1-t)-.011-.038*sq(sin(PI*t))
        -.008*i+w*(.01+.006*i)*sin(PI*t)**.54;
      const bump=.017*(1-w*w);
      return [(1+bump)*sin(a)*cos(p),(1.139+bump)*sin(p),(.992+bump)*cos(a)*cos(p)+.023,w*.012,t];
    });
    ball([s*.889,.208,.036],[.119,.403,.285],hair,2,s*.154);
    ball([s*.9,-.231,-.026],[.164,.265,.144],mix(skin,'ae4c2e',.21),3,-s*.254);
    ball([s*.92,-.24,.099],[.076,.145,.046],mix(skin,'a43f2e',.39),3,-s*.28);
    ball([s*.942,-.465,.208],[.066,.068,.055],'efc880',4);
    ball([s*.942,-.559,.191],[.032,.078,.047],'e6bf96',4);
    ball([s*.942,-.614,.224],[.061,.079,.067],'e6fcfc',5);
  }
  ball([0,0,0],[.943,1.132,.816],skin,1,0,112);
  grid(57,21,mix(skin,'88362c',.119),6,(u,t)=>{
    const a=(2*u-1)*PI, radius=.345+.169*(1-t)**3-.042*sin(PI*t);
    const ridge=exp(-sq((abs(a)-.19-1.06*t)/.24));
    return [radius*sin(a),-1.56+.982*t,-.168+(.376+.112*sq(1-t))*cos(a)+.013*ridge*sin(PI*t)];
  });
  const surface=(x:number,y:number,lift:number):Point=>
    [x,y,.632-.096*sq(x)-.215*sq(y+2.532)-.129*max(0,abs(x)-1.23)**1.5+lift];
  grid(83,38,jacket,7,(q,v)=>{
    const x=(2*q-1)*(1.767-.057*v**3),a=abs(x);
    const neck=-1.263-.198*tanh(2.6*a)-.142*sq(x)-1.23*sq(max(a-1.28,0));
    const y=-2.842+v*(neck+2.842);
    return surface(x,y,-.075*v**9-.065*exp(-sq((a-1.261-.121*(y+2.14))/.051))
      -.046*exp(-sq((a-.822+.35*(y+2.23))/.137))+.018*sin(22*a+5*y)*exp(-sq((a-1.32)/.25)));
  });
  function panel(a:V2[],b:V2[],hex:string,lift:number,drape=.02,mat=7){
    function path(points:V2[],v:number):V2{
      const q=v*(points.length-1),i=min(Math.floor(q),points.length-2),t=q-i;
      return [points[i][0]*(1-t)+points[i+1][0]*t,points[i][1]*(1-t)+points[i+1][1]*t];
    }
    const dx=b[0][0]-a[0][0],dy=b[0][1]-a[0][1],z=a[a.length-1];
    const flip=dx*(z[1]-a[0][1])-dy*(z[0]-a[0][0])<0;
    grid(11,25,hex,mat,(q,v)=>{
      const [x,y]=path(a,v),[x2,y2]=path(b,v),u=flip?1-q:q;
      return surface(x+(x2-x)*u,y+(y2-y)*u,lift+drape*sin(PI*u));
    });
  }
  panel([[-.064,-2.64],[-.427,-1.54],[-.35,-1.259]],[[.064,-2.64],[.427,-1.54],[.35,-1.259]],'e3ecf4',.049);
  for(const s of [-1,1]){
    const side=(points:V2[]):V2[]=>points.map(([x,y])=>[s*x,y]);
    const outer=side([[.204,-2.716],[.785,-1.762],[.641,-1.685],[.739,-1.601],[.388,-1.317]]);
    const inner=side([[0,-2.69],[.241,-2.088],[.285,-1.96],[.33,-1.812],[.34,-1.311]]);
    panel(inner,outer,trim,.086,.039);
    panel(inner,inner.map(([x,y])=>[x+s*.013,y-.005]),'e2b366',.115,.002,8);
    panel(side([[.291,-1.833],[.065,-1.463],[.18,-1.297]]),side([[.294,-1.832],[.461,-1.486],[.352,-1.193]]),'f8f9fa',.154,.044);
    const shade=mix(accent,'00273a',.393);
    panel(side([[.096,-2.068],[.034,-1.817],[-.089,-1.527]]),side([[.33,-2.198],[.183,-1.88],[.137,-1.561]]),
      s<0?shade:accent,.225+s*.009,.056,9);
    panel(side([[.023,-1.653],[.126,-1.499],[.35,-1.357]]),side([[.052,-1.749],[.311,-1.536],[.363,-1.324]]),
      s<0?accent:shade,.216,.068,9);
  }
  ball([0,-1.586,.751],[.167,.127,.105],accent,9,-.197);
  ball([.038,-1.591,.848],[.04,.041,.018],'ebc476',8);
  for(let i=0;i<3;i++){
    const x=.81,y=-1.963-i*.046;
    panel([[x,y],[x+.30-i*.061,y+.057]],[[x+.021,y-.039],[x+.301-i*.061,y+.057]],'e8be76',.092,.011,8);
  }
  return {vertices:new Float32Array(vertices),indices:new Uint32Array(indices)};
}
