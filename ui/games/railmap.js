import {arcade,range,rand,dist,clamp,colors,ink,cream,gold,mint,rose,blue} from './playfield.js';
const stops=[[58,115],[265,78],[255,293],[92,320],[165,205],[54,226],[172,76],[295,182],[179,333],[236,160],[125,152],[173,262]];
const zoneColor=['#185a8c','#b53d5c','#2c7f57','#8a4ea6','#b86b1d','#2d6f8e'];
export function route(lines,src,dest){
  const q=[[src]],seen=new Set([src]);
  for(const path of q){
    const here=path.at(-1);
    if(here===dest)return path;
    for(const line of lines){
      const i=line.indexOf(here);if(i<0)continue;
      for(const next of [line[i-1],line[i+1]]){
        if(next==null||seen.has(next))continue;
        seen.add(next);q.push([...path,next]);
      }
    }
  }
  return [];
}
function start(){return {score:0,lines:[[],[],[]],active:0,stops:range(4).map(()=>[]),red:range(4).fill(0),trains:[[],[],[]],time:0,next:1,phase:'plan',extra:0,speed:1};}
function station(i){const [x,y]=stops[i];return {x,y};}
function nearest(pos,n){return stops.findIndex(([x,y],i)=>i<n&&Math.hypot(x-pos.x,y-pos.y)<24);}
function train(i=0){return {i,dir:i?-1:1,t:0,people:[]};}
function resetLine(s){
  const k=s.active,l=s.lines[k];
  for(const a of s.trains[k])s.stops[l[a.i]].push(...a.people);
  s.extra+=Math.max(0,s.trains[k].length-1);s.lines[k]=[];s.trains[k]=[];
}
function board(s,a,l){
  const i=l[a.i];if(a.i===l.length-1)a.dir=-1;else if(!a.i)a.dir=1;
  const j=l[a.i+a.dir],q=s.stops[i];
  for(let k=0;k<q.length&&a.people.length<5;){
    const path=route(s.lines,i,q[k]);
    if(path[1]===j)a.people.push(...q.splice(k,1));else k++;
  }
}
function link(s,i,f){
  if(i<0)return;
  const l=s.lines[s.active];if(l.includes(i))return;
  l.push(i);if(l.length===2)s.trains[s.active].push(train());
  f.sound('rail');const a=station(i);f.burst(a.x,a.y,colors[s.active],'',5);f.ring(a.x,a.y,colors[s.active],28,.3);
}
function shapeBadge(p,x,y,i,r,fill,stroke){
  const kind=i%4;
  if(kind===0){
    p.dot(x,y,r,stroke||ink);p.dot(x,y,r-2.5,fill);
  }else if(kind===1){
    p.box(x-r,y-r,r*2,r*2,stroke||ink,r*.35);p.box(x-r+2.5,y-r+2.5,(r-2.5)*2,(r-2.5)*2,fill,r*.22);
  }else if(kind===2){
    const h=r*1.16;
    p.poly([x,y-h,x+h,y+h*.82,x-h,y+h*.82],stroke||ink);
    const h2=(r-3)*1.12;
    p.poly([x,y-h2+1,x+h2,y+h2*.8,x-h2,y+h2*.8],fill);
  }else{
    const h=r*1.12;
    p.poly([x,y-h,x+h,y,x,y+h,x-h,y],stroke||ink);
    const h2=r-2.8;
    p.poly([x,y-h2,x+h2,y,x,y+h2,x-h2,y],fill);
  }
}
export default arcade({id:'railmap',name:'地铁调度员',art:'🚇',accent:'#24b89c',light:'#d9fff5',note:'画出城市交通网 · 1×/2× 调度',live:true,continuous:true,
  how:'选颜色，点站或从末站划到下一站。站台几何形状与乘客徽章一一对应，线路共用车站可换乘。右上可切 2× 倍速，超七人持续十秒会拥堵，运送八十人通关。'},{
  start,moving:s=>s.phase==='run',cancel(s){delete s.pen;},
  drag(s,type,pos,down,f){
    if(type==='up'||type==='cancel'){delete s.pen;return;}
    if(type==='down'&&nearest(pos,s.stops.length)<0)return;
    if(type==='move'&&!s.pen)return;
    s.pen=pos;link(s,nearest(pos,s.stops.length),f);
  },
  act(s,k,f){
    if(k==='go'){s.phase='run';f.sound('rail');f.banner('地铁全线开通运营!',mint,.8,148);}
    else if(k==='fast'){s.speed=s.speed===2?1:2;f.sound('select');}
    else if(k==='clear')resetLine(s);
    else if(k==='extra'){s.trains[s.active].push(train(s.lines[s.active].length-1));s.extra--;f.sound('launch');f.banner((s.active+1)+' 号线增发新车!',blue,.75,148);}
    else if(k.startsWith('stop'))link(s,+k.slice(4),f);
    else{s.active=+k;f.sound('select');}
  },
  step(s,dt,f){
    dt*=(s.speed||1);
    let update=false;
    s.time+=dt;
    if(s.stops.length<stops.length&&s.time>14*(s.stops.length-3)){
      s.stops.push([]);s.red.push(0);if(s.stops.length%2===0)s.extra++;
      const np=stops[s.stops.length-1];
      f.sound('levelUp');f.ring(np[0],np[1],gold,42,.45);f.burst(np[0],np[1],gold,'新站开通',10);update=true;
    }
    if((s.next-=dt)<=0){
      const i=rand(s.stops.length);s.stops[i].push((i+1+rand(s.stops.length-1))%s.stops.length);
      s.next=Math.max(.56,1.25-s.time*.005);
    }
    s.trains.forEach((list,k)=>list.forEach(a=>{
      const l=s.lines[k];
      if(!a.t)board(s,a,l);
      const j=a.i+a.dir;
      a.t+=dt*110/dist(station(l[a.i]),station(l[j]));
      if(a.t>=1){
        a.i=j;a.t=0;
        // The arrival frame is painted before the next boarding step.
        if(j===l.length-1||j===0)a.dir=-a.dir;
        const id=l[j],q=s.stops[id];
        for(const dest of a.people){
          if(dest===id){s.score++;f.sound('xp');f.burst(...stops[id],mint,'',4);}
          else q.push(dest);
        }
        a.people=[];
      }
    }));
    for(let i=0;i<s.stops.length;i++){
      s.red[i]=clamp(s.red[i]+dt*(s.stops[i].length>7?1:-1),0,10);
      if(s.red[i]>=10){f.shake(7,.28);f.end(false,(i+1)+' 号站拥堵，已送达 '+s.score+' 人');return;}
    }
    if(s.score>=80)f.end(true,'交通畅通！送达八十人');
    return update;
  },
  draw(s,p,t){
    const {box,dot,txt,line,hit,btn,bar,ring}=p;
    box(0,0,340,460,'#f5f0dd',0);
    for(let i=0;i<20;i++){line(i*18,0,i*18,372,'#e5e0cc',1);line(0,i*18,340,i*18,'#e5e0cc',1);}
    // Smooth continuous curved river (bank -> water -> shimmer in separate passes so round caps never overlap)
    const riverPass=(col,w,dy=0)=>{
      p.g.beginPath();
      for(let i=-1;i<=16;i++){
        const rx=i*26,ry=196+35*Math.cos(i*.55)+dy;
        i===-1?p.g.moveTo(rx,ry):p.g.lineTo(rx,ry);
      }
      p.g.strokeStyle=col;p.g.lineWidth=w;p.g.stroke();
    };
    riverPass('#cde6ee',34);riverPass('#9ad2e4',26);riverPass('#ffffff44',2,-3);
    // Header HUD with progress bar & speed toggle
    box(0,0,340,42,ink,0);
    txt('送达 '+s.score+'/80',52,15,13,mint);
    bar(14,27,82,s.score/80,mint,5);
    txt('全城 '+s.stops.length+' 站',188,21,13.5,gold);
    btn('fast',(s.speed||1)+'×',282,6,48,s.speed===2?gold:blue,30);
    // Metro tracks & trains
    s.lines.forEach((l,k)=>{
      const c=['#08877c','#d73961','#d48a09'][k];
      for(let j=1;j<l.length;j++){
        line(...stops[l[j-1]],...stops[l[j]],cream,11);
        line(...stops[l[j-1]],...stops[l[j]],c,6.8);
      }
      if(s.pen&&s.active===k&&l.length)line(...stops[l.at(-1)],s.pen.x,s.pen.y,c,3.2);
      for(const a of s.trains[k]){
        const [x,y]=stops[l[a.i]],[u,v]=stops[l[a.i+a.dir]];
        p.at(x+(u-x)*a.t,y+(v-y)*a.t,Math.atan2(v-y,u-x),()=>{
          box(-15,-7.5,30,15,c,5.5,cream);
          box(8,-4.5,5,9,gold,2);
          a.people.forEach((_,i)=>dot(-10+i*3.4,0,1.6,cream));
        });
      }
    });
    // Shape-coded stations + pulsing overload alarm + matching passenger icons
    s.stops.forEach((q,i)=>{
      const [x,y]=stops[i],tail=s.lines[s.active].at(-1)===i;
      const zc=zoneColor[i%zoneColor.length];
      if(s.red[i]>0){
        const pulse=20+((t*24+i*5)%14);
        ring(x,y,pulse,rose,2.4,Math.max(.2,1-(pulse-20)/14));
      }
      shapeBadge(p,x,y,i,16,cream,tail?'#168867':zc);
      txt(i+1,x,y+.5,13,ink);
      hit('stop'+i,x-20,y-20,40,40,'车站 '+(i+1));
      q.slice(0,5).forEach((n,j)=>{
        const u=x+(j-Math.min(4,q.length-1)/2)*13.5,py=y+24;
        shapeBadge(p,u,py,n,6.5,zoneColor[n%zoneColor.length],cream);
        txt(n+1,u,py+.4,8.5,cream);
      });
      if(q.length>5){
        box(x+17,y-23,24,15,rose,7);
        txt('+'+(q.length-5),x+29,y-15.5,10,cream);
      }
      if(s.red[i])bar(x-22,y-27,44,s.red[i]/10,'#de3154',5);
    });
    // Bottom dispatch console
    box(0,372,340,88,ink,0);
    for(let i=0;i<3;i++)btn(String(i),(s.active===i?'● ':'')+(i+1)+' 号线',9+i*109,377,103,colors[i],34,s.active===i);
    btn('clear','重画本线',9,418,104,'#243154',34);
    if(s.phase==='plan')btn('go','开通运营',122,418,208,gold,34,true);
    else if(s.extra&&s.lines[s.active].length>=2)btn('extra','增派新车 × '+s.extra,122,418,208,blue,34,true);
    else txt('点站续线 · 同形状送达',224,435,12.5,cream);
  }
});
