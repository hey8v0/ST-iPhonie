import {arcade,dist,clamp,wait,colors,ink,cream,gold,mint,rose,blue} from './playfield.js';
const pockets=[{x:28,y:58},{x:312,y:58},{x:28,y:224},{x:312,y:224},{x:28,y:390},{x:312,y:390}];
const ball=(x,y,id)=>({x,y,id,vx:0,vy:0});
function start(){
  const balls=[ball(170,308,0)];
  for(let i=0;i<4;i++)for(let j=0;j<=i;j++)balls.push(ball(170+(j-i/2)*21,160-i*18.2,balls.length));
  return {balls,sinking:[],score:0,phase:'aim',turn:0,points:[0,0],msg:'向后拉杆，瞄准幽灵球击球',count:0,streak:0};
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
// Raycast for exact ghost-ball collision (rail or first object ball!)
function traceAim(cue,others,angle){
  const dx=Math.cos(angle),dy=Math.sin(angle);
  let bestT=420,hitBall=null,wallNormal=null;
  if(dx<-1e-4){const t=(38-cue.x)/dx;if(t>0&&t<bestT){bestT=t;wallNormal={x:1,y:0};}}
  if(dx>1e-4){const t=(302-cue.x)/dx;if(t>0&&t<bestT){bestT=t;wallNormal={x:-1,y:0};}}
  if(dy<-1e-4){const t=(68-cue.y)/dy;if(t>0&&t<bestT){bestT=t;wallNormal={x:0,y:1};}}
  if(dy>1e-4){const t=(380-cue.y)/dy;if(t>0&&t<bestT){bestT=t;wallNormal={x:0,y:-1};}}
  for(const o of others){
    if(o.dead)continue;
    const fx=o.x-cue.x,fy=o.y-cue.y,proj=fx*dx+fy*dy;
    if(proj<=0)continue;
    const perp2=fx*fx+fy*fy-proj*proj;
    if(perp2>=400)continue;
    const t=proj-Math.sqrt(400-perp2);
    if(t>0&&t<bestT){bestT=t;hitBall=o;wallNormal=null;}
  }
  const gx=cue.x+dx*bestT,gy=cue.y+dy*bestT;
  return {gx,gy,hitBall,wallNormal,dx,dy,t:bestT};
}
function shot(s,a,v,f){
  const c=s.balls[0];c.vx=Math.cos(a)*v;c.vy=Math.sin(a)*v;
  s.phase='roll';s.aim=null;s.scratch=false;s.count=0;f.sound('cue');
}
function plan(s){
  const [cue,...rest]=s.balls;
  let best=Infinity,angle=0,speed=400;
  for(const t of rest)for(const p of pockets){
    const d=dist(t,p),x=(p.x-t.x)/d,y=(p.y-t.y)/d;
    const target={x:t.x-20*x,y:t.y-20*y},v=dist(target,cue);
    const align=((target.x-cue.x)*x+(target.y-cue.y)*y)/v;
    const cost=d+v+450*(1-align);
    if(cost<best){best=cost;angle=Math.atan2(target.y-cue.y,target.x-cue.x);speed=clamp(240+(d+v)*.8,270,630);}
  }
  return [angle+(Math.random()-.5)*.13,speed];
}
function settle(s,f){
  if(s.scratch){
    s.points[s.turn]=Math.max(0,s.points[s.turn]-1);s.streak=0;
    const c=s.balls[0];c.dead=false;
    for(let j=0;j<15;j++){c.x=170+(j%5-2)*25;c.y=310+Math.floor(j/5)*24;if(s.balls.slice(1).every(b=>dist(b,c)>21))break;}
  }
  if(!s.turn&&s.count&&!s.scratch){
    s.streak=(s.streak||0)+s.count;
    if(s.streak>=2)f.banner(s.streak+' 连进好球!',gold,.85,152);
  }else if(!s.turn)s.streak=0;
  s.score=s.points[0]*100+(s.streak>=2?s.streak*15:0);
  s.msg=s.scratch?'白球落袋，扣一分并换手':s.count?'漂亮进球！继续击球':'换手出杆';
  if(s.balls.length===1){
    const [a,b]=s.points;f.end(a>b,(a===b?'平局 · ':'')+'比分 '+a+' 比 '+b);return;
  }
  if(!s.count||s.scratch)s.turn=1-s.turn;
  s.phase='aim';if(s.turn)wait(s);
}
export default arcade({id:'pocket',name:'迷你台球',art:'🎱',accent:'#1db09c',light:'#e9ffbf',note:'幽灵球瞄准 · 连进清台',live:true,
  how:'在桌面任意处往反方向拉杆蓄力，松手击球。瞄准时会显示幽灵球落点与目标球折射路线。进球连杆，白球落袋扣分换手。'},{
  start,moving:s=>s.phase==='roll'||(s.sinking&&s.sinking.length>0),cancel(s){s.aim=null;},
  act(s,k,f){if(k==='cpu')shot(s,...plan(s),f);},
  drag(s,type,pos,down,f){
    if(s.turn||s.phase!=='aim')return;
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
        const pk=pockets.find(p=>dist(p,b)<15);
        if(pk){
          b.dead=true;b.vx=b.vy=0;
          if(!s.sinking)s.sinking=[];
          s.sinking.push({x:b.x,y:b.y,px:pk.x,py:pk.y,id:b.id,t:.26});
          if(b.id){s.points[s.turn]++;s.count++;}else s.scratch=true;
          f.sound('sink');f.ring(pk.x,pk.y,b.id?gold:rose,30,.34);f.burst(pk.x,pk.y,b.id?gold:rose,b.id?'+1':'犯规',10);continue;
        }
        if(b.x<38||b.x>302){b.vx=(b.x<38?1:-1)*Math.abs(b.vx)*.87;b.x=clamp(b.x,38,302);}
        if(b.y<68||b.y>380){b.vy=(b.y<68?1:-1)*Math.abs(b.vy)*.87;b.y=clamp(b.y,68,380);}
        const v=Math.hypot(b.vx,b.vy),scale=v>3?Math.max(0,1-d*(.69+58/v)):0;
        b.vx*=scale;b.vy*=scale;
      }
      for(let j=0;j<s.balls.length;j++)for(let k=j+1;k<s.balls.length;k++){
        const a=s.balls[j],b=s.balls[k];
        if(!a.dead&&!b.dead){
          const imp=collide(a,b);
          if(imp>33){f.sound('clack');if(imp>220){f.shake(3.4,.13);f.burst((a.x+b.x)/2,(a.y+b.y)/2,cream,'',6,'spark');}}
        }
      }
    }
    s.balls=s.balls.filter(b=>!b.dead||!b.id);
    if(!s.balls.some(b=>b.vx||b.vy)){settle(s,f);return true;}
  },
  draw(s,p,t){
    const {txt,box,line,dot,bar,ring,glow}=p;
    p.sky('#2d2436','#131424',t);
    txt('你 '+s.points[0],56,22,16.5,mint);
    txt('电脑 '+s.points[1],284,22,16.5,rose);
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
    // Shrinking pocket fall-in animations
    for(const q of s.sinking||[]){
      const k=q.t/.26,x=q.px+(q.x-q.px)*k,y=q.py+(q.y-q.py)*k,r=10*k;
      dot(x,y,r,q.id===8?ink:q.id?colors[q.id%6]:cream);
    }
    const c=s.balls[0];
    if(s.aim&&!c.dead){
      const {a,v}=s.aim,tr=traceAim(c,s.balls.slice(1),a);
      // Dashed cue aim line up to ghost ball
      const steps=Math.max(2,Math.floor(tr.t/9));
      for(let j=1;j<steps;j++)dot(c.x+tr.dx*j*9,c.y+tr.dy*j*9,1.5,'#fff7dfbb');
      // Ghost cue ball circle
      ring(tr.gx,tr.gy,10,cream,1.6,.82);
      if(tr.hitBall){
        // Object ball predicted path!
        const ob=tr.hitBall,od=dist({x:tr.gx,y:tr.gy},ob)||1;
        const ox=(ob.x-tr.gx)/od,oy=(ob.y-tr.gy)/od;
        line(ob.x,ob.y,ob.x+ox*76,ob.y+oy*76,gold,2.4);
        dot(ob.x+ox*76,ob.y+oy*76,3,gold);
        // Cue tangent deflection line
        const dotP=tr.dx*ox+tr.dy*oy;
        const tx=tr.dx-ox*dotP,ty=tr.dy-oy*dotP,tl=Math.hypot(tx,ty);
        if(tl>.05)line(tr.gx,tr.gy,tr.gx+tx/tl*34,tr.gy+ty/tl*34,blue,1.6);
      }else if(tr.wallNormal){
        // Wall reflection vector
        const rx=tr.wallNormal.x?-tr.dx:tr.dx,ry=tr.wallNormal.y?-tr.dy:tr.dy;
        line(tr.gx,tr.gy,tr.gx+rx*52,tr.gy+ry*52,'#fff7df88',1.6);
      }
      // Wooden cue stick
      p.at(c.x,c.y,a,()=>{
        const x=-16-v*38;
        line(x,0,x-148,0,'#e8b679',6);line(x-100,0,x-152,0,ink,8);line(x,0,x-5,0,cream,6);
      });
      const pc=v>.75?rose:v>.4?gold:mint;
      bar(24,424,228,v,pc,11);
      txt(v>.75?'大力':v>.4?'中力':'轻推',290,429.5,13,pc);
    }else{
      box(44,418,252,26,'#111c32c0',12,'#ffffff1c');
      txt(s.msg,170,431,13.5,cream,242);
    }
    for(const {x,y,id,dead} of s.balls){
      if(dead)continue;
      const stripe=id>=9;
      const col=id===8?'#1b2338':id?colors[id%6]:cream;
      dot(x+1.4,y+3.4,10,'#08142c6c');
      dot(x,y,10,stripe?cream:col);
      if(stripe)box(x-9.2,y-4.6,18.4,9.2,col,4);
      if(id){dot(x,y,5.6,cream);txt(id,x,y+.4,9,ink,11);}
      dot(x-3.8,y-4.6,2.4,'#ffffffc8');
    }
  }
});
