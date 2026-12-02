const fs=require('fs'),zlib=require('zlib');
function decode(f){const b=fs.readFileSync(f);let p=8,w,h,bd,ct,idat=[],pal,trns;
while(p<b.length){const len=b.readUInt32BE(p),type=b.toString('ascii',p+4,p+8),data=b.slice(p+8,p+8+len);
if(type==='IHDR'){w=data.readUInt32BE(0);h=data.readUInt32BE(4);bd=data[8];ct=data[9];}
else if(type==='PLTE')pal=data;else if(type==='tRNS')trns=data;else if(type==='IDAT')idat.push(data);p+=12+len;}
const raw=zlib.inflateSync(Buffer.concat(idat));const ch={0:1,2:3,3:1,4:2,6:4}[ct];const bpp=Math.max(1,ch*bd/8);const stride=Math.ceil(w*ch*bd/8);
const out=Buffer.alloc(h*stride);let prev=Buffer.alloc(stride);
for(let y=0;y<h;y++){const ft=raw[y*(stride+1)];const line=raw.slice(y*(stride+1)+1,(y+1)*(stride+1));const cur=Buffer.alloc(stride);
for(let i=0;i<stride;i++){const a=i>=bpp?cur[i-bpp]:0,up=prev[i],c=i>=bpp?prev[i-bpp]:0;let v=line[i];
if(ft===1)v+=a;else if(ft===2)v+=up;else if(ft===3)v+=(a+up)>>1;else if(ft===4){const pp=a+up-c,pa=Math.abs(pp-a),pb=Math.abs(pp-up),pc=Math.abs(pp-c);v+=(pa<=pb&&pa<=pc)?a:(pb<=pc?up:c);}cur[i]=v&255;}
cur.copy(out,y*stride);prev=cur;}
const px=(x,y)=>{const o=y*stride;if(ct===6)return[...out.slice(o+x*4,o+x*4+4)];if(ct===2)return[...out.slice(o+x*3,o+x*3+3),255];
if(ct===3){const i=out[o+x];return[pal[i*3],pal[i*3+1],pal[i*3+2],trns&&i<trns.length?trns[i]:255]}if(ct===4)return[out[o+x*2],out[o+x*2],out[o+x*2],out[o+x*2+1]];return[out[o+x],out[o+x],out[o+x],255]};
return{w,h,ct,bd,px};}
module.exports=decode;
if(require.main===module){const im=decode(process.argv[2]);console.log(im.w,im.h,'ct',im.ct,'bd',im.bd,'corner',im.px(2,2));
const y0=+process.argv[3]||0,y1=+process.argv[4]||im.h,step=+process.argv[5]||6;
for(let y=y0;y<y1;y+=step){let s='';for(let x=0;x<im.w;x+=4){const p=im.px(x,y);s+=p[3]<100?' ':(p[0]+p[1]+p[2]<200?'#':(p[0]>235&&p[1]>235&&p[2]>235?'w':'.'))}console.log(String(y).padStart(3),s)}}
