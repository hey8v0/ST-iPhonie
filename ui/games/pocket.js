import {arcade,dist,clamp,wait,colors,ink,cream,gold,mint,rose,blue} from './playfield.js';
const pockets=[{x:28,y:58},{x:312,y:58},{x:28,y:224},{x:312,y:224},{x:28,y:390},{x:312,y:390}];
const ball=(x,y,id)=>({x,y,id,vx:0,vy:0});
const modes=['十球对战','自由练习','限杆挑战','分组八球'];
const spins=['中杆','高杆','低杆','左旋','右旋'];
const group=id=>id===8?2:id>8?1:0;
function legal(s,b){
  if(s.mode!==3)return true;
  const left=s.balls.some(q=>q.id&&!q.dead&&group(q.id)===s.turn);
  return group(b.id)===(left?s.turn:2);
}
function start(mode=0){
  if(!Number.isInteger(mode))mode=0;
  const balls=[ball(170,308,0)];
  const rack=mode===3?[1,9,2,10,8,3,4,11,5,12,13,6,14,7,15]:null;
  for(let i=0;i<(rack?5:4);i++)for(let j=0;j<=i;j++)balls.push(ball(170+(j-i/2)*21,160-i*18.2,rack?.[balls.length-1]||balls.length));
  return {balls,mode,spin:0,shots:0,sinking:[],score:0,phase:'aim',turn:0,points:[0,0],msg:'向后拉杆，瞄准幽灵球击球',count:0,streak:0,guide:true};
}
export function collide(a,b){
  const d=dist(a,b);if(!d||d>=20)return;
  const x=(b.x-a.x)/d,y=(b.y-a.y)/d,rel=(a.vx-b.vx)*x+(a.vy-b.vy)*y;
  const sep=(20-d)/2;
  a.x-=x*sep;a.y-=y*sep;b.x+=x*sep;b.y+=y*sep;
  if(rel<=0)return;
  const v=.98*rel;
  a.vx-=x*v;a.vy-=y*v;b.vx+=x*v;b.vy+=y*v;return rel;
}
// Raycast from `origin` along unit vector (dx, dy) against pockets, inner rails, and remaining balls.
function traceRay(origin, others, dx, dy, maxDist = 420) {
  let bestT = maxDist, hitBall = null, wallNormal = null, hitPocket = null;
  if (dx < -1e-4) { const t = (38 - origin.x) / dx; if (t > 0 && t < bestT) { bestT = t; wallNormal = {x: 1, y: 0}; } }
  if (dx > 1e-4) { const t = (302 - origin.x) / dx; if (t > 0 && t < bestT) { bestT = t; wallNormal = {x: -1, y: 0}; } }
  if (dy < -1e-4) { const t = (68 - origin.y) / dy; if (t > 0 && t < bestT) { bestT = t; wallNormal = {x: 0, y: 1}; } }
  if (dy > 1e-4) { const t = (380 - origin.y) / dy; if (t > 0 && t < bestT) { bestT = t; wallNormal = {x: 0, y: -1}; } }
  // Check pockets along the ray (pocket capture radius = 15, generous visual funnel = 16.5)
  for (const pk of pockets) {
    const fx = pk.x - origin.x, fy = pk.y - origin.y, proj = fx * dx + fy * dy;
    if (proj <= 0 || proj > bestT + 18) continue;
    const perp2 = fx * fx + fy * fy - proj * proj;
    if (perp2 <= 16.5 * 16.5) {
      const t = Math.max(0, proj - Math.sqrt(Math.max(0, 16.5 * 16.5 - perp2)));
      if (t <= bestT + 6) { bestT = proj; hitPocket = pk; wallNormal = null; }
    }
  }
  for (const o of others) {
    if (o.dead) continue;
    const fx = o.x - origin.x, fy = o.y - origin.y, proj = fx * dx + fy * dy;
    if (proj <= 0) continue;
    const perp2 = fx * fx + fy * fy - proj * proj;
    if (perp2 >= 400) continue;
    const t = proj - Math.sqrt(400 - perp2);
    if (t > 0 && t < bestT) { bestT = t; hitBall = o; wallNormal = null; hitPocket = null; }
  }
  return {gx: origin.x + dx * bestT, gy: origin.y + dy * bestT, hitBall, wallNormal, hitPocket, dx, dy, t: bestT};
}

// Full aim prediction: cue -> ghost ball + object ball trajectory (with pocket lock) or rail rebound.
export function traceAim(cue, others, angle) {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const first = traceRay(cue, others, dx, dy, 420);
  let targetTrace = null;
  let reboundTrace = null;
  if (first.hitBall) {
    const ob = first.hitBall;
    const od = dist({x: first.gx, y: first.gy}, ob) || 1;
    const ox = (ob.x - first.gx) / od, oy = (ob.y - first.gy) / od;
    const rest = others.filter(b => b !== ob && !b.dead);
    targetTrace = traceRay(ob, rest, ox, oy, 260);
  } else if (first.wallNormal) {
    const rx = first.wallNormal.x ? -dx : dx, ry = first.wallNormal.y ? -dy : dy;
    reboundTrace = traceRay({x: first.gx, y: first.gy}, others, rx, ry, 130);
  }
  return {...first, targetTrace, reboundTrace};
}

function drawDashedBeam(p, x1, y1, x2, y2, dash, gap, col, width, shadowCol = '#061a1690') {
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  if (len < 3) return;
  const ux = dx / len, uy = dy / len, step = dash + gap;
  for (let d = 0; d < len; d += step) {
    const d2 = Math.min(len, d + dash);
    const ax = x1 + ux * d, ay = y1 + uy * d, bx = x1 + ux * d2, by = y1 + uy * d2;
    if (shadowCol) p.line(ax, ay, bx, by, shadowCol, width + 2.2);
    p.line(ax, ay, bx, by, col, width);
  }
}

function drawArrowHead(p, tipX, tipY, ux, uy, size, col, shadowCol = '#061a16b0') {
  const bx = tipX - ux * size, by = tipY - uy * size;
  const px = -uy * (size * 0.62), py = ux * (size * 0.62);
  p.poly([tipX, tipY, bx + px, by + py, bx - px, by - py], col, shadowCol);
}
function shot(s,a,v,f){
  s.shots=(s.shots||0)+1;
  s.follow=s.turn?0:[0,.32,-.38,0,0][s.spin||0];
  s.english=s.turn?0:[0,0,0,-.24,.24][s.spin||0];
  s.first=null;s.foul=false;s.eight=null;
  s.stroke={x:s.balls[0].x,y:s.balls[0].y,a};
  f.motion('cue',.16);
  const c=s.balls[0];c.vx=Math.cos(a)*v;c.vy=Math.sin(a)*v;
  s.phase='roll';s.aim=null;s.scratch=false;s.count=0;f.sound('cue',{power:clamp((v-80)/680,.25,1.1)});
}
// Test the two swept paths with a full ball diameter of clearance.
export function clearPath(a,b,balls){
  const x=b.x-a.x,y=b.y-a.y,dd=x*x+y*y;
  if(dd<.001)return false;
  return balls.every(o=>{
    if(o===a||o===b||o.dead)return true;
    const u=clamp(((o.x-a.x)*x+(o.y-a.y)*y)/dd,0,1);
    return Math.hypot(o.x-a.x-x*u,o.y-a.y-y*u)>=19.96;
  });
}
export function plan(s){
  const [cue,...rest]=s.balls;
  let best=Infinity,angle=0,speed=400;
  const valid=rest.filter(b=>legal(s,b));
  for(const t of valid)for(const p of pockets){
    const d=dist(t,p),x=(p.x-t.x)/d,y=(p.y-t.y)/d;
    const target={x:t.x-20*x,y:t.y-20*y},v=dist(target,cue);
    const align=((target.x-cue.x)*x+(target.y-cue.y)*y)/v;
    if(align<.26||target.x<38||target.x>302||target.y<68||target.y>380)continue;
    const blockers=rest.filter(b=>b!==t);
    if(!clearPath(cue,target,blockers)||!clearPath(t,p,blockers))continue;
    const cost=d+v+450*(1-align);
    if(cost<best){best=cost;angle=Math.atan2(target.y-cue.y,target.x-cue.x);speed=clamp(240+(d+v)*.8,270,630);}
  }
  if(!Number.isFinite(best)){
    const nearest=valid.sort((a,b)=>dist(cue,a)-dist(cue,b));
    const t=nearest.find(b=>clearPath(cue,b,rest))||nearest[0]||rest[0];
    if(t)angle=Math.atan2(t.y-cue.y,t.x-cue.x);
  }
  return [angle+(Math.random()-.5)*.075,speed];
}
function settle(s,f){
  if(s.scratch){
    if(s.mode!==3)s.points[s.turn]=Math.max(0,s.points[s.turn]-1);
    s.streak=0;
    const c=s.balls[0];c.dead=false;
    for(let j=0;j<15;j++){c.x=170+(j%5-2)*25;c.y=310+Math.floor(j/5)*24;if(s.balls.slice(1).every(b=>dist(b,c)>21))break;}
  }
  if(s.mode===3){
    s.score=s.points[0]*100;
    if(s.eight!=null){
      const win=!!(s.eight&&!s.foul&&!s.scratch)!==!!s.turn;
      f.end(win,(s.eight&&!s.foul&&!s.scratch?'合法打进黑八':'黑八犯规')+' · '+(win?'你获胜':'电脑获胜'),s.score+(win?200:0));
      return;
    }
    if(!s.first)s.foul=true;
    if(s.foul||s.scratch||!s.count)s.turn=1-s.turn;
    s.msg=s.foul||s.scratch?'犯规换手':s.count?'进球连杆':'换手';
    s.phase='aim';if(s.turn)wait(s);return;
  }
  if(!s.turn&&s.count&&!s.scratch){
    s.streak=(s.streak||0)+s.count;
    if(s.streak>=2)f.banner(s.streak+' 连进好球!',gold,.85,152);
  }else if(!s.turn)s.streak=0;
  s.score=s.points[0]*100+(s.streak>=2?s.streak*15:0);
  s.msg=s.scratch?'白球落袋，扣一分并换手':s.count?'漂亮进球！继续击球':'换手出杆';
  if(s.mode===1||s.mode===2){
    const clear=s.balls.length===1;
    if(clear||s.mode===2&&s.shots>=15){
      f.end(clear,(clear?'成功清台':'杆数用完')+' · '+s.shots+' 杆 · 进球 '+(11-s.balls.length));return;
    }
    s.phase='aim';s.msg=s.scratch?'白球落袋':'继续击球';return;
  }
  if(s.balls.length===1){
    const [a,b]=s.points;f.end(a>b,(a===b?'平局 · ':'')+'比分 '+a+' 比 '+b);return;
  }
  if(!s.count||s.scratch)s.turn=1-s.turn;
  s.phase='aim';if(s.turn)wait(s);
}
export default arcade({id:'pocket',name:'迷你台球',art:'🎱',accent:'#1db09c',light:'#e9ffbf',note:'幽灵球瞄准 · 连进清台',live:true,
  how:'开杆前点左下切模式，右下换击点。反向拖动蓄力，松手击球，拉回取消。限杆 15 杆。分组局你打全色，电脑打花色，清完己方再打黑八。先碰错球或白球落袋换手，违规进黑八判负。'},{
  start,moving:s=>s.phase==='roll'||(s.sinking&&s.sinking.length>0),cancel(s){s.aim=null;},
  act(s,k,f){
    if(k==='cpu')shot(s,...plan(s),f);
    else if(k==='mode'&&s.shots===0&&s.phase==='aim'){
      const guide=s.guide;
      Object.assign(s,start(((s.mode||0)+1)%4),{guide});
      f.sound('tap');
    }else if(k==='spin'&&s.phase==='aim'&&!s.turn){
      s.spin=((s.spin||0)+1)%5;f.sound('tap');
    }else if(k==='guide'){
      s.guide=s.guide===false;
      s.aim=null;
      s.msg=s.guide?'已开启瞄准辅助线':'已关闭辅助线 · 进阶手感挑战';
      f.sound('click',{style:'toggle-metal',on:s.guide});
    }
  },
  drag(s,type,pos,down,f){
    if(s.turn||s.phase!=='aim'||down?.key!=null)return;
    const a=Math.atan2(down.y-pos.y,down.x-pos.x),v=Math.min(1,dist(down,pos)/120);
    if(type==='up'&&v>.075)shot(s,a,80+680*v,f);
    else s.aim=type==='cancel'||type==='up'?null:{a,v};
  },
  step(s,dt,f){
    if(s.sinking)s.sinking=s.sinking.filter(q=>(q.t-=dt)>0);
    if(s.phase!=='roll')return;
    const n=Math.ceil(dt*160),d=dt/n;
    for(let i=0;i<n;i++){
      for(const b of s.balls){
        if(b.dead)continue;
        b.x+=b.vx*d;b.y+=b.vy*d;
        b.roll=((b.roll||0)+Math.hypot(b.vx,b.vy)*d/10)%(2*Math.PI);
        const pk=pockets.find(p=>dist(p,b)<15);
        if(pk){
          b.dead=true;b.vx=b.vy=0;
          if(!s.sinking)s.sinking=[];
          s.sinking.push({x:b.x,y:b.y,px:pk.x,py:pk.y,id:b.id,t:.26});
          if(!b.id)s.scratch=true;
          else if(s.mode===3){
            if(b.id===8)s.eight=!s.balls.some(q=>q.id&&!q.dead&&group(q.id)===s.turn);
            else{s.points[group(b.id)]++;if(group(b.id)===s.turn)s.count++;}
          }else{s.points[s.turn]++;s.count++;}
          f.sound('sink',{pan:pk.x/170-1});f.ring(pk.x,pk.y,b.id?gold:rose,30,.34);f.burst(pk.x,pk.y,b.id?gold:rose,b.id?'+1':'犯规',10);continue;
        }
        if(!b.id&&s.english){
          if(b.x<38||b.x>302){b.vy+=s.english*b.vx;s.english=0;}
          else if(b.y<68||b.y>380){b.vx-=s.english*b.vy;s.english=0;}
        }
        if(b.x<38||b.x>302){const spd=Math.abs(b.vx);b.vx=(b.x<38?1:-1)*spd*.87;b.x=clamp(b.x,38,302);if(spd>42)f.sound('cushion',{force:clamp(spd/420,.25,1)});}
        if(b.y<68||b.y>380){const spd=Math.abs(b.vy);b.vy=(b.y<68?1:-1)*spd*.87;b.y=clamp(b.y,68,380);if(spd>42)f.sound('cushion',{force:clamp(spd/420,.25,1)});}
        const v=Math.hypot(b.vx,b.vy),scale=v>3?Math.max(0,1-d*(.69+58/v)):0;
        b.vx*=scale;b.vy*=scale;
      }
      for(let j=0;j<s.balls.length;j++)for(let k=j+1;k<s.balls.length;k++){
        const a=s.balls[j],b=s.balls[k];
        if(!a.dead&&!b.dead){
          const imp=collide(a,b);
          if(imp&&!a.id&&!s.first){
            s.first=b.id;s.foul=!legal(s,b);
            const impulse=(s.follow||0)*imp/20;
            a.vx+=(b.x-a.x)*impulse;a.vy+=(b.y-a.y)*impulse;
          }
          if(imp>33){f.sound('clack',{pan:a.x/170-1,force:clamp(imp/360,.3,1.15)});if(imp>220){f.shake(3.4,.13);f.burst((a.x+b.x)/2,(a.y+b.y)/2,cream,'',6,'spark');}}
        }
      }
    }
    s.balls=s.balls.filter(b=>!b.dead||!b.id);
    if(!s.balls.some(b=>b.vx||b.vy)){settle(s,f);return true;}
  },
  draw(s,p,t){
    const {txt,box,line,dot,bar,ring,glow}=p;
    p.sky('#2d2436','#131424',t);
    txt((s.mode===3?'全色 ':'你 ')+s.points[0],56,22,16.5,mint);
    txt(s.mode===1?'已打 '+s.shots+' 杆':s.mode===2?'余 '+(15-s.shots)+' 杆':(s.mode===3?'花色 ':'电脑 ')+s.points[1],284,22,16.5,rose);
    box(112,8,116,28,'#111c32d0',14,s.turn?rose:gold);
    txt(s.turn?'电脑出杆':s.streak>=2?'连进 ×'+s.streak:'轮到你出杆',170,22,13,s.turn?rose:gold);
    // Mahogany rails, brass corner accents & overhead lamp lit felt
    box(8,40,324,369,'#7c462b',22,'#d4a064');
    box(22,52,296,344,'#0f433a',13);
    box(28,58,284,332,p.grad(58,332,'#166e59','#208f79'),9);
    glow(170,210,145,'#ffffff',.08);
    line(30,308,310,308,'#ffffff34',1);dot(170,160,3.2,'#ffffff54');
    for(let i=1;i<8;i++)for(const x of [15,325])dot(x,59+i*41,2.2,cream);
    for(const a of pockets){dot(a.x,a.y,16.5,'#c99f6c');dot(a.x,a.y,13,'#08121f');}
    // Bottom rail shows whose group is left or the current cue-tip offset.
    const guideOn=s.guide!==false;
    box(122,391.5,96,16,'#3a2013',8,guideOn?'#e2b778a8':'#9c7a5672');
    dot(132.5,399.5,2.7,guideOn?'#5ef2a8':'#7e6c5e');
    txt(s.shots===0?'等待开杆':s.mode===3?'全色 / 花色':modes[s.mode||0],175,399.8,10.2,cream,76);

    // Shrinking pocket fall-in animations
    for(const q of s.sinking||[]){
      const k=q.t/.26,x=q.px+(q.x-q.px)*k,y=q.py+(q.y-q.py)*k,r=10*k;
      dot(x,y,r,q.id===8?ink:q.id?colors[q.id%6]:cream);
    }
    const c=s.balls[0];
    const aimTr=s.aim&&!c.dead?traceAim(c,s.balls.slice(1),s.aim.a):null;
    // Highlight target pocket glow underneath balls if shot is lined straight into a pocket (only when guide is ON)
    if(guideOn&&aimTr?.targetTrace?.hitPocket){
      const pk=aimTr.targetTrace.hitPocket;
      glow(pk.x,pk.y,26,'#5ef2a8',.55);
      ring(pk.x,pk.y,15.5,'#5ef2a8',2.6,.95);
    }else if(guideOn&&aimTr?.hitPocket){
      const pk=aimTr.hitPocket;
      glow(pk.x,pk.y,24,rose,.5);
      ring(pk.x,pk.y,15.5,rose,2.4,.9);
    }
    const recoil=p.motion('cue');
    if(recoil&&s.stroke)p.at(s.stroke.x,s.stroke.y,s.stroke.a,()=>{
      const x=-11-46*(1-recoil);line(x,0,x-140,0,'#e8b679',6);line(x,0,x-6,0,cream,6);
    });
    if(aimTr){
      const {a,v}=s.aim;
      if(guideOn){
        // 1. High-contrast white dashed cue beam (cue rim -> ghost ball center)
        const startD=Math.min(aimTr.t,11);
        drawDashedBeam(p,c.x+aimTr.dx*startD,c.y+aimTr.dy*startD,aimTr.gx,aimTr.gy,9,6,'#ffffff',2.3,'#061a1695');
      }else{
        // Pro / hard mode: minimal 26px sight tick right off the white ball, no ghost ball or bounce helpers
        const stub=Math.min(aimTr.t,36);
        if(stub>12)drawDashedBeam(p,c.x+aimTr.dx*12,c.y+aimTr.dy*12,c.x+aimTr.dx*stub,c.y+aimTr.dy*stub,5,4,'#fff7dfaa',1.7,'#061a1655');
      }
      // 2. Cue stick behind cue ball
      p.at(c.x,c.y,a,()=>{
        const x=-16-v*38;
        line(x,0,x-148,0,'#e8b679',6);line(x-100,0,x-152,0,ink,8);line(x,0,x-5,0,cream,6);
      });
    }
    for(const {x,y,id,dead,roll=0,vx,vy} of s.balls){
      if(dead)continue;
      const stripe=id>=9;
      const col=id===8?'#1b2338':id?colors[id%6]:cream;
      dot(x+1.4,y+3.4,10,'#08142c6c');
      dot(x,y,10,stripe?cream:col);
      if(stripe)box(x-9.2,y-4.6,18.4,9.2,col,4);
      if(id)p.at(x,y,!p.reduced&&(vx||vy)?roll:0,()=>{dot(0,0,5.6,cream);txt(id,0,.4,9,ink,11);});
      dot(x-3.8,y-4.6,2.4,'#ffffffc8');
    }
    // 3. Draw crisp ghost ball, target lock ring & predicted trajectory ABOVE balls (when guide is ON)
    if(aimTr){
      const {v}=s.aim;
      const inPocket=guideOn&&!!aimTr.targetTrace?.hitPocket;
      const scratchWarn=guideOn&&!!aimTr.hitPocket;
      if(guideOn){
        // Frosted ghost ball + double-contrast ring + center crosshair dot
        dot(aimTr.gx,aimTr.gy,10,scratchWarn?'#ff6b8138':'#ffffff30');
        ring(aimTr.gx,aimTr.gy,10,'#061a1695',3.8,.95);
        ring(aimTr.gx,aimTr.gy,10,scratchWarn?rose:'#ffffff',2,.98);
        dot(aimTr.gx,aimTr.gy,2.3,scratchWarn?rose:'#ffffff');
        if(aimTr.hitBall&&aimTr.targetTrace){
          const ob=aimTr.hitBall,tt=aimTr.targetTrace;
          const pathCol=inPocket?'#5ef2a8':'#ffd84d';
          // Target ball lock halo
          ring(ob.x,ob.y,11.6,'#061a1690',3.6,.9);
          ring(ob.x,ob.y,11.6,pathCol,2.1,.98);
          // Bold full-length object ball trajectory ray with dark outline + arrowhead (always visible even on tight rack breaks!)
          const sx=ob.x+tt.dx*10,sy=ob.y+tt.dy*10;
          const rayLen=Math.max(24,tt.t-10);
          const ex=sx+tt.dx*rayLen,ey=sy+tt.dy*rayLen;
          line(sx,sy,ex,ey,'#061a1695',5);
          line(sx,sy,ex,ey,pathCol,2.7);
          drawArrowHead(p,ex,ey,tt.dx,tt.dy,9,pathCol);
          // Subtle cue deflection stub (clearly shorter & cyan-tinted so it never confuses with white cue beam or bold target arrow)
          const dotP=aimTr.dx*tt.dx+aimTr.dy*tt.dy;
          const gain=1-[0,.32,-.38,0,0][s.spin||0];
          const tx=aimTr.dx-tt.dx*dotP*gain,ty=aimTr.dy-tt.dy*dotP*gain,tl=Math.hypot(tx,ty);
          if(tl>.18){
            const ux=tx/tl,uy=ty/tl;
            const tail=traceRay({x:aimTr.gx,y:aimTr.gy},s.balls.filter(b=>b!==c&&b!==ob),ux,uy,90*tl);
            drawDashedBeam(p,aimTr.gx,aimTr.gy,tail.gx,tail.gy,4,4,'#7ce8ffcc',1.9,'#061a1668');
          }
        }else if(aimTr.reboundTrace){
          const rt=aimTr.reboundTrace;
          drawDashedBeam(p,aimTr.gx,aimTr.gy,rt.gx,rt.gy,7,6,'#fff4cc',2,'#061a1680');
          dot(rt.gx,rt.gy,2.8,'#fff4cc');
        }
      }
      // Power bar + live aim lock status
      const cancel=v<=.075;
      const pc=cancel?'#8c9bb3':inPocket?'#5ef2a8':v>.75?rose:v>.4?gold:mint;
      bar(24,424,206,v,pc,11);
      const lbl=cancel?'取消':scratchWarn?'防落袋':inPocket?'锁袋!':v>.75?'大力':v>.4?'中力':'轻推';
      txt(lbl,280,429.5,13,scratchWarn?rose:pc,92);
    }else{
      if(s.shots===0&&s.phase==='aim')p.btn('mode',modes[s.mode||0]+' ›',8,413,107,gold,42);
      else txt(s.msg,58,434,12,cream,98);
      p.btn('guide',guideOn?'辅助线开':'辅助线关',121,413,98,guideOn?mint:blue,42,false,guideOn?'关闭瞄准辅助线':'开启瞄准辅助线');
      if(s.phase==='aim'&&!s.turn){
        const spin=s.spin||0;
        p.btn('spin',spins[spin]+' ›',225,413,107,cream,42);
        p.dot(242,434,9,'#d2baa0');p.dot(242,433,8,'#fff');
        p.dot(242+([0,0,0,-4,4][spin]),433+([0,-4,4,0,0][spin]),2.5,'#b63d44');
      }
    }
  }
});
