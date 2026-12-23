'use strict';
const mgu=require('./kit/mgu'),G=require('./kit/gauges'),path=require('path');
const signals=require('./kit/signals'),headless=require('./headless');
const { decode: decodePng } = require('./png');
// Bootstrap the fixed read-only socket independently of the RHMI start(ctx)
// callback. BMW autostart CONFIG_STATE may provide no rhmiApplication.
headless.start({signals,log:mgu.log,dataDir:path.resolve(__dirname,'../../data'),processRef:process});
const locales=require('./locales'),idriveLanguage=require('./kit/idrive-language');
const releases=require('./releases');

const rasterRuns = src => {
 const d = src.d, w = src.w, h = src.h;
 // Join matching runs across rows to avoid seams inside solid areas.
 let previousRuns = new Map();
 const runs = [];
 const keepRun = run => runs.push(run);
 for (let y = 0; y < h; y++) {
  const currentRuns = new Map();
  let run = -1, last = -1;
  for (let x = 0; x <= w; x++) {
   let color = -1;
   if (x < w) {
    const p = (y * w + x) * 4;
    const a = Math.round(d[p + 3] / 17) * 17;
    if (a >= 32) {
     const r = Math.round(d[p] / 17) * 17;
     const g = Math.round(d[p + 1] / 17) * 17;
     const b = Math.round(d[p + 2] / 17) * 17;
     color = (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255)) >>> 0;
    }
   }
   if (color !== last) {
    if (last !== -1) {
     const id = run + ':' + x + ':' + last;
     const rect = previousRuns.get(id);
     if (rect) {
      rect.height++;
      previousRuns.delete(id);
      currentRuns.set(id, rect);
     } else {
      currentRuns.set(id, { x: run, y, width: x - run, height: 1, color: last });
     }
    }
    run = color === -1 ? -1 : x;
    last = color;
   }
  }
  previousRuns.forEach(keepRun);
  previousRuns = currentRuns;
 }
 previousRuns.forEach(keepRun);
 return runs;
};

let artwork;
function loadArtwork() {
 if (artwork) return artwork;
 artwork = [
  ['brmodz_logo.png', 300, 124, 490, 58, null],
  ['qr_instagram.png', 116, 120, 418, 366, 7],
  ['qr_facebook.png', 116, 120, 582, 366, 8],
  ['qr_kofi.png', 116, 120, 746, 366, 9]
 ].map(([file, width, height, x, y, label]) => ({
  x, y, width, label,
  runs: rasterRuns(decodePng(path.join(__dirname, file), width, height))
 }));
 return artwork;
}

mgu.run({start(ctx){
 let language='en';
 const closeScreen=()=>ctx.ui.close('MAIN');
 ctx.ui.onClick('BTN_CLOSE',closeScreen);
 ctx.hideButton('BTN_CLOSE');
 idriveLanguage.watch(ctx,value=>{
  language=Object.prototype.hasOwnProperty.call(locales,value)?value:'en';
  ctx.ui.text('BTN_CLOSE',locales[language][5]);
 });
 ctx.loop('MAIN',1,()=>{
  const theme=ctx.theme(),cv=ctx.canvas(1600,520).clear(theme.bg);
  const words=locales[language];
  const history=releases[language]||releases.en;
  function fitted(text, centerX, y, size, color, maxWidth, font){
   const opts={literal:true,align:'center',font:font||'label'};
   const width=cv.textWidth(text,size,opts);
   cv.text(text,centerX,y,width>maxWidth?size*maxWidth/width:size,color,opts);
  }
  G.panel(cv,theme,24,44,1552,468,null);

  const scale=cv.place?cv.place.scale:1;
  const edge=coordinate=>Math.round(coordinate*scale)/scale;
  for(const { x, y, width, label, runs } of loadArtwork()){
   for(const run of runs){
    const left=edge(x+run.x), top=edge(y+run.y);
    const right=edge(x+run.x+run.width), bottom=edge(y+run.y+run.height);
    if(bottom<=top) continue;
    cv.fillRect(left,top,right-left,bottom-top,'#'+(run.color>>>0).toString(16).padStart(8,'0'));
   }
   if(label!==null) fitted(words[label],x+width/2,502,14,theme.text,155);
  }

  fitted('DATA PROVIDER',640,212,28,theme.text,900,'bold');
  fitted(words[0],640,238,19,theme.text,900);
  fitted(words[1],640,262,16,theme.dim,900);
  fitted(words[2],640,284,16,theme.dim,900);
  fitted(words[3],640,306,16,theme.dim,900);
  fitted(words[4]+' '+ctx.spec.version,640,330,15,theme.dim,900);
  fitted(words[6],640,352,15,theme.text,900,'bold');

  cv.text(words[10],1120,80,22,theme.text,{literal:true,font:'bold'});
  history.forEach(([version,label],index)=>{
   const y=105+index*24;
   cv.text(version,1120,y,14,theme.text,{literal:true,font:'bold'});
   const width=cv.textWidth(label,14,{literal:true});
   cv.text(label,1186,y,width>360?14*360/width:14,theme.dim,{literal:true});
  });

  if(ctx.display.own()){
   G.button(cv,theme,1185,430,300,50,words[5],closeScreen,{key:'close'});
  }
  return ctx.ui.image('MAIN_GFX',cv);
 });
}});
