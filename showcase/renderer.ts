import shaders from 'virtual:shaders';
import { lanGeometry } from './lanGeometry';

const {sin,cos,max,min,round}=Math;
const unit=(x:number)=>min(1,max(0,x));
const smooth=(x:number)=>{const t=unit(x);return t*t*(3-2*t);};
function hash(i:number,salt:number) {
  const k=sin(7.71*i+salt)*1673.731;
  return k-Math.floor(k);
}
const skyVertex=`#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,.95,1.);
}`;

// The preview applies a procedural expression envelope while the system reads
// fixed directions. It never claims viseme-level alignment or invokes LAM.
export function createLan(canvas:HTMLCanvasElement) {
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:true,depth:true,powerPreference:'low-power'});
  if(!gl)throw Error('WebGL2 unavailable');
  const resources:(()=>void)[]=[];
  const dispose=()=>{while(resources.length)resources.pop()!();};
  function program(vertex:string,fragment:string){
    const p=gl!.createProgram();
    if(!p)throw Error('Program unavailable');
    resources.push(()=>gl!.deleteProgram(p));
    for(const [type,code] of [[gl!.VERTEX_SHADER,vertex],[gl!.FRAGMENT_SHADER,fragment]] as const){
      const shader=gl!.createShader(type);
      if(!shader)throw Error('Shader unavailable');
      gl!.shaderSource(shader,code);gl!.compileShader(shader);
      const good=gl!.getShaderParameter(shader,gl!.COMPILE_STATUS);
      if(good)gl!.attachShader(p,shader);
      const report=good?'':gl!.getShaderInfoLog(shader);
      gl!.deleteShader(shader);
      if(!good)throw Error('Shader compile: '+report);
    }
    gl!.linkProgram(p);
    if(!gl!.getProgramParameter(p,gl!.LINK_STATUS))throw Error('Shader link: '+gl!.getProgramInfoLog(p));
    return p;
  }
  try{
    const face=program(shaders.vertex,shaders.fragment);
    const sky=program(skyVertex,shaders.sky);
    const {vertices,indices}=lanGeometry();
    const vao=gl.createVertexArray();
    if(!vao)throw Error('No vertex array');
    resources.push(()=>gl.deleteVertexArray(vao));
    gl.bindVertexArray(vao);
    const vbo=gl.createBuffer(),ibo=gl.createBuffer();
    resources.push(()=>{gl.deleteBuffer(vbo);gl.deleteBuffer(ibo);});
    if(!vbo||!ibo)throw Error('Missing buffers');
    gl.bindBuffer(gl.ARRAY_BUFFER,vbo);
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW);
    let offset=0;
    for(const [key,n] of [['vertex',3],['normal',3],['pigment',3],['material',1],['detail',2]] as const){
      const loc=gl.getAttribLocation(face,key);
      if(loc>=0){
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc,n,gl.FLOAT,false,48,offset);
      }
      offset+=4*n;
    }
    const loc=(k:string)=>gl.getUniformLocation(face,k);
    const eyes=loc('eyes'), mouth=loc('mouth'), rotation=loc('rotation'), muscle=loc('muscle');
    const breath=loc('breath'), nod=loc('nod'), brows=loc('brows');
    gl.useProgram(face);
    gl.uniform1f(loc('makeup'),1);
    gl.uniform4f(loc('features'),1,.01,.20,1);
    gl.enable(gl.DEPTH_TEST);
    const skyWidth=gl.getUniformLocation(sky,'width'), xScale=loc('xScale');
    let previousWidth=0;
    function resize(){
      const width=max(480,min(1480,round(620*canvas.clientWidth/max(1,canvas.clientHeight))));
      if(width===previousWidth)return false;
      previousWidth=width;
      canvas.width=width;
      gl!.viewport(0,0,canvas.width,canvas.height);
      gl!.useProgram(sky);
      gl!.uniform1f(skyWidth,width);
      gl!.useProgram(face);
      gl!.uniform1f(xScale,480/width);
      return true;
    }
    resize();
    function draw(t:number,turn:number,active:number,gesture:number){
      if(!gl||gl.isContextLost())return;
      const frame=t*30,block=Math.floor(frame/133);
      let d=frame%133-(31+Math.round(50*hash(block,13.1)));
      if(d>8&&hash(block,2.3)<.135)d-=11;
      const blink=smooth((d+2.65)/2.5)*(1-smooth((d-.42)/4.7));
      const beat=sin(4.1*t), smile=.18+.18*gesture;
      const yaw=turn*.42+.057*sin(.823*t)+.032*sin(1.54*t+.3);
      const chin=.019*sin(1.76*t)-.009*cos(.78*t)+.027*beat*active+gesture*.082;
      const opening=active*unit(.45+.29*sin(26*t)+.21*sin(17*t+.72)+.13*sin(44*t));
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.bindVertexArray(null);
      gl.useProgram(sky);gl.drawArrays(gl.TRIANGLES,0,3);
      gl.useProgram(face);gl.bindVertexArray(vao);
      gl.uniform3f(rotation,chin,yaw,.022*sin(1.074*t+.82)-.011*cos(.67*t)-.024*gesture);
      gl.uniform4f(eyes,blink,blink**1.14,-.116*sin(yaw)+.006*sin(2.7*t),.108*sin(chin)+.003*sin(1.87*t));
      gl.uniform4f(mouth,opening,active*(.25+.24*sin(12.3*t)),smile+active*.1*cos(11.2*t),.02*active*beat);
      gl.uniform4f(muscle,.14*active+.32*gesture,.13*sin(.87*t+.21),.09*active,active);
      const lift=.009*sin(1.32*t)+.02*active+.044*gesture-.007*blink;
      gl.uniform2f(brows,lift+.008*sin(.83*t),lift-.008*sin(.83*t));
      gl.uniform1f(nod,.007*sin(1.41*t)+gesture*.012);
      gl.uniform1f(breath,.014*sin(1.53*t+.2*sin(.43*t))+.0045*sin(2.72*t-.38));
      gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_INT,0);
    }
    draw(0,0,0,0);
    if(gl.getError()!==gl.NO_ERROR)throw Error('Could not draw the guide');
    return {draw,resize,dispose};
  }catch(error){dispose();throw error;}
}
