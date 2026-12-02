// Splits the reference shirts into recolorable layers (body / trim / deco) as luminance maps.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
const decode = require('./png.js');
const SRC = process.argv[2], OUT = process.argv[3], DBG = process.argv[4];

function crc32(buf){let c, crc=0xffffffff;for(let n=0;n<buf.length;n++){c=(crc^buf[n])&0xff;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crc=(crc>>>8)^c;}return (crc^0xffffffff)>>>0;}
function encode(w,h,rgba){
  const raw=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++){raw[y*(w*4+1)]=0;rgba.copy?rgba.copy(raw,y*(w*4+1)+1,y*w*4,(y+1)*w*4):Buffer.from(rgba.buffer).copy(raw,y*(w*4+1)+1,y*w*4,(y+1)*w*4);}
  const chunk=(t,d)=>{const l=Buffer.alloc(4);l.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc32(td));return Buffer.concat([l,td,c]);};
  const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',zlib.deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
function hsv([r,g,b]){r/=255;g/=255;b/=255;const mx=Math.max(r,g,b),mn=Math.min(r,g,b),d=mx-mn;let h=0;
  if(d){if(mx===r)h=((g-b)/d)%6;else if(mx===g)h=(b-r)/d+2;else h=(r-g)/d+4;h*=60;if(h<0)h+=360;}return[h,mx?d/mx:0,mx];}
const lum=([r,g,b])=>.299*r+.587*g+.114*b;

const im = decode(SRC);
// crop boxes and logo boxes in source coords
const SHIRTS = {
  tee:  {box:[20,15,280,228], logo:[85,70,207,128], logoSize:108, decoBox:[40,112,112,228], mirror:{c:126,x:126,y:0},
         trim:([h,s,v])=>h>=30&&h<=70&&s>.4&&v>.45,
         deco:([h,s,v])=>(h>=295||h<=20)&&s>.3&&v>.35,
         bodyLike:([h,s,v])=>h>=235&&h<=295&&s>.2},
  tank: {box:[285,15,515,228], logo:[300,78,470,132], logoSize:110, decoBox:[285,140,515,215], mirror:{c:100,x:100,y:0},
         trim:([h,s,v])=>(h>=315||h<=15)&&s>.35&&v>.5,
         deco:([h,s,v])=>h>=235&&h<=300&&s>.2&&v>.42,
         bodyLike:([h,s,v])=>v<.4&&s<.6}
};

function morph(m,w,h,r,grow){const o=new Uint8Array(w*h);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){let v=grow?0:1;
    outer:for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){if(dx*dx+dy*dy>r*r)continue;const yy=y+dy,xx=x+dx;
      const s=(yy<0||yy>=h||xx<0||xx>=w)?0:m[yy*w+xx];if(grow&&s){v=1;break outer}if(!grow&&!s){v=0;break outer}}
    o[y*w+x]=v;}return o;}
function inpaint(L,known,region,w,h){ // onion-peel diffusion of luminance into region\known
  const val=Float32Array.from(L), k=Uint8Array.from(known);
  let todo=true, guard=0;
  while(todo && guard++<400){todo=false;const nk=Uint8Array.from(k);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=y*w+x;if(!region[p]||k[p])continue;
      let s=0,n=0;for(const[dx,dy]of[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1],[1,-1],[-1,1]]){const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=w||yy>=h)continue;const q=yy*w+xx;if(k[q]){s+=val[q];n++}}
      if(n){val[p]=s/n;nk[p]=1}else todo=true;}
    k.set(nk);}
  return val;}
function stats(L,mask){const a=[];for(let i=0;i<mask.length;i++)if(mask[i])a.push(L[i]);a.sort((x,y)=>x-y);
  const med=a[a.length>>1];let v=0;for(const x of a)v+=(x-med)**2;return{lref:+med.toFixed(1),std:+Math.sqrt(v/a.length).toFixed(2)};}
function layerPNG(w,h,L,alpha){const b=Buffer.alloc(w*h*4);for(let i=0;i<w*h;i++){const g=Math.max(0,Math.min(255,Math.round(L[i])));b[i*4]=b[i*4+1]=b[i*4+2]=g;b[i*4+3]=alpha[i];}return b;}
const dataURL=(w,h,b)=>'data:image/png;base64,'+encode(w,h,b).toString('base64');

const result = {};
for(const [name,cfg] of Object.entries(SHIRTS)){
  const [x0,y0,x1,y1]=cfg.box, w=x1-x0, h=y1-y0, N=w*h;
  // the reference is drawn slightly turned; mirror the right half so the shirt sits straight on a front-facing avatar
  const src=(x,y)=>cfg.mirror&&x<cfg.mirror.x&&y>=cfg.mirror.y ? im.px(x0+2*cfg.mirror.c-x,y+y0) : im.px(x+x0,y+y0);
  const A=new Uint8Array(N), L=new Float32Array(N), cls=new Uint8Array(N); // 1 body 2 trim 3 deco 4 logo
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=y*w+x, px=src(x,y);A[p]=px[3];L[p]=lum(px);if(px[3]<20)continue;
    const c=hsv(px), sx=x+x0, sy=y+y0, inLogo=sx>=cfg.logo[0]&&sx<cfg.logo[2]&&sy>=cfg.logo[1]&&sy<cfg.logo[3];
    const inDeco=sx>=cfg.decoBox[0]&&sx<cfg.decoBox[2]&&sy>=cfg.decoBox[1]&&sy<cfg.decoBox[3];
    cls[p]= inLogo&&!cfg.bodyLike(c) ? 4 : cfg.trim(c) ? 2 : inDeco&&cfg.deco(c) ? 3 : 1;}
  // logo: grow a little so its white rim/antialiasing goes too
  // logo area = rounded box around the logo pixels, so no outline ghosts survive the inpaint
  {let a=w,b=h,c=0,d=0;for(let p=0;p<N;p++)if(cls[p]===4){const x=p%w,y=p/w|0;a=Math.min(a,x);c=Math.max(c,x);b=Math.min(b,y);d=Math.max(d,y)}
   const cx=(a+c)/2,cy=(b+d)/2,rx=(c-a)/2+5,ry=(d-b)/2+5;
   for(let y=0;y<h;y++)for(let x=0;x<w;x++){const p=y*w+x,u=Math.abs(x-cx)/rx,v=Math.abs(y-cy)/ry;if(u**4+v**4<=1&&A[p]>=20&&cls[p]!==2)cls[p]=4;}}
  // deco: grow 1px to catch antialiased edges, but not into trim
  let dm=new Uint8Array(N);for(let p=0;p<N;p++)dm[p]=cls[p]===3;dm=morph(dm,w,h,1,true);
  for(let p=0;p<N;p++)if(dm[p]&&A[p]>=20&&cls[p]===1&&hsv(src(p%w,p/w|0))[1]>.15&&name==='tee')cls[p]=3;
  // the tank X outlines/highlights blend into the dark body: take a wider margin around them
  if(name==="tank"){let dx=new Uint8Array(N);for(let p=0;p<N;p++)dx[p]=cls[p]===3;dx=morph(dx,w,h,6,true);
    for(let p=0;p<N;p++)if(dx[p]&&cls[p]===1)cls[p]=5;}   // 5 = removed, filled from the body around it
  // silhouette without deco: fill enclosed holes, then close notches the deco left on the edges
  const S0=new Uint8Array(N);for(let p=0;p<N;p++)S0[p]=A[p]>=20&&cls[p]!==3&&cls[p]!==5;
  const ext=new Uint8Array(N), st=[];for(let x=0;x<w;x++){st.push(x,(h-1)*w+x)}for(let y=0;y<h;y++){st.push(y*w,y*w+w-1)}
  while(st.length){const p=st.pop();if(ext[p]||S0[p])continue;ext[p]=1;const x=p%w,y=p/w|0;if(x>0)st.push(p-1);if(x<w-1)st.push(p+1);if(y>0)st.push(p-w);if(y<h-1)st.push(p+w);}
  let S=new Uint8Array(N);for(let p=0;p<N;p++)S[p]=!ext[p];
  // close the notches only around the deco, so armpits and other concave corners keep their shape
  {let dmask=new Uint8Array(N);for(let p=0;p<N;p++)dmask[p]=cls[p]===3;const near=morph(dmask,w,h,12,true);
   const Sc=morph(morph(S,w,h,10,true),w,h,10,false);for(let p=0;p<N;p++)S[p]=S[p]||(Sc[p]&&near[p]);}
  // where the deco sat on the side edges, redraw the edge as a straight line between the rows above and below
  {let ya=h,yb=-1;for(let p=0;p<N;p++)if(cls[p]===3||cls[p]===5){const y=p/w|0;ya=Math.min(ya,y);yb=Math.max(yb,y)}
   if(yb>=0&&name==="tank"){ya=Math.max(0,ya-2);yb=Math.min(h-1,yb+2);
     const edges=y=>{let l=-1,r=-1;for(let x=0;x<w;x++)if(S0[y*w+x]){if(l<0)l=x;r=x}return[l,r]};
     const [la,ra]=edges(ya),[lb,rb]=edges(yb);
     if(la>=0&&lb>=0)for(let y=ya+1;y<yb;y++){const t=(y-ya)/(yb-ya),l=la+(lb-la)*t,r=ra+(rb-ra)*t;
       for(let x=0;x<w;x++){const p=y*w+x;S[p]=x>=Math.round(l)&&x<=Math.round(r)?1:0;}}}}
  // body layer
  const bodyKnown=new Uint8Array(N);for(let p=0;p<N;p++)bodyKnown[p]=cls[p]===1&&A[p]>200&&cfg.bodyLike(hsv(src(p%w,p/w|0)));
  // drop bright outliers (bow/X highlights blended into the edge)
  {const st=stats(L,bodyKnown);for(let p=0;p<N;p++)if(bodyKnown[p]&&L[p]>st.lref+3*st.std+4)bodyKnown[p]=0;}
  const bodyL=inpaint(L,bodyKnown,S,w,h);
  const bodyA=new Uint8Array(N);for(let p=0;p<N;p++)bodyA[p]=S[p]?(cls[p]===3||!S0[p]?255:A[p]):0;
  // trim layer: close gaps left by deco, keep inside silhouette
  let tm=new Uint8Array(N);for(let p=0;p<N;p++)tm[p]=cls[p]===2;
  // the hem band must reach the bottom edge: anything under the lowest band pixel is band too
  for(let x=0;x<w;x++){let low=-1;for(let y=h-1;y>=h*.7;y--)if(tm[y*w+x]){low=y;break}
    if(low<0)continue;for(let y=low+1;y<h;y++)if(A[y*w+x]>=20)tm[y*w+x]=1;}
  const tmC=morph(morph(tm,w,h,7,true),w,h,7,false);for(let p=0;p<N;p++)tmC[p]=tmC[p]&&S[p];
  const trimKnown=new Uint8Array(N);for(let p=0;p<N;p++)trimKnown[p]=cls[p]===2&&A[p]>200;
  const trimL=inpaint(L,trimKnown,tmC,w,h);
  const trimA=new Uint8Array(N);for(let p=0;p<N;p++)trimA[p]=tmC[p]?(cls[p]===2?A[p]:(cls[p]===3?255:A[p])):0;
  // deco layer
  const decoA=new Uint8Array(N);for(let p=0;p<N;p++)decoA[p]=cls[p]===3?A[p]:0;
  // geometry
  let left=w,right=0,top=h,bot=0;const rowY=Math.round(h*.55);
  for(let x=0;x<w;x++)if(S[rowY*w+x]){left=Math.min(left,x);right=Math.max(right,x)}
  for(let p=0;p<N;p++)if(S[p]){const y=p/w|0;top=Math.min(top,y);bot=Math.max(bot,y)}
  let lx0=w,ly0=h,lx1=0,ly1=0;for(let p=0;p<N;p++)if(cls[p]===4){const x=p%w,y=p/w|0;lx0=Math.min(lx0,x);lx1=Math.max(lx1,x);ly0=Math.min(ly0,y);ly1=Math.max(ly1,y)}
  let dx0=w,dy0=h,dx1=0,dy1=0;for(let p=0;p<N;p++)if(decoA[p]){const x=p%w,y=p/w|0;dx0=Math.min(dx0,x);dx1=Math.max(dx1,x);dy0=Math.min(dy0,y);dy1=Math.max(dy1,y)}
  if(dx1<dx0){dx0=dy0=0;dx1=dy1=0;}
  const dw=dx1-dx0+1, dh=dy1-dy0+1, dL=new Float32Array(dw*dh), dA=new Uint8Array(dw*dh);
  for(let y=0;y<dh;y++)for(let x=0;x<dw;x++){const p=(y+dy0)*w+x+dx0;dL[y*dw+x]=L[p];dA[y*dw+x]=decoA[p]}
  // silhouette edge at each row (for placing a deco from the other shirt)
  const edgeL=[],edgeR=[];for(let y=0;y<h;y++){let l=-1,r=-1;for(let x=0;x<w;x++)if(S[y*w+x]){if(l<0)l=x;r=x}edgeL.push(l);edgeR.push(r)}
  result[name]={w,h,torso:{l:left,r:right,top,bot,rowY},edgeL,edgeR,
    logo:{cx:cfg.mirror?cfg.mirror.c:(lx0+lx1)/2,cy:(ly0+ly1)/2,size:cfg.logoSize||lx1-lx0+1},
    body:{img:dataURL(w,h,layerPNG(w,h,bodyL,bodyA)),...stats(L,bodyKnown)},
    trim:{img:dataURL(w,h,layerPNG(w,h,trimL,trimA)),...stats(L,trimKnown)},
    deco:{img:dataURL(dw,dh,layerPNG(dw,dh,dL,dA)),x:dx0,y:dy0,w:dw,h:dh,...stats(dL,dA.map(a=>a>200))}};
  if(DBG){const dbg=Buffer.alloc(N*4);const col={0:[0,0,0,0],1:[120,90,220,255],2:[250,220,0,255],3:[255,60,140,255],4:[40,200,255,255]};
    for(let p=0;p<N;p++){const c=A[p]<20&&!S[p]?[0,0,0,0]:(col[cls[p]]||[0,0,0,0]);dbg.set(c,p*4);if(S[p]&&A[p]<20)dbg.set([200,200,200,255],p*4)}
    fs.writeFileSync(path.join(DBG,name+'-cls.png'),encode(w,h,dbg));
    fs.writeFileSync(path.join(DBG,name+'-body.png'),encode(w,h,layerPNG(w,h,bodyL,bodyA)));
    fs.writeFileSync(path.join(DBG,name+'-trim.png'),encode(w,h,layerPNG(w,h,trimL,trimA)));}
  console.log(name,{w,h,torso:result[name].torso,logo:result[name].logo,body:[result[name].body.lref,result[name].body.std],trim:[result[name].trim.lref,result[name].trim.std],deco:[dx0,dy0,dw,dh,result[name].deco.lref,result[name].deco.std]});
}
fs.writeFileSync(OUT,'// Generated from ref-shirts.png by the shirt layer extractor: luminance maps + geometry\nwindow.SHIRT_DATA='+JSON.stringify(result)+';\n');
