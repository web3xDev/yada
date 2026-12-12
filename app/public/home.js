// Landing page behaviour (moved from index.html): the mascot's speech bubble,
// the shrinking nav, the agent-kit tabs, the feature cards' entrance and the
// example chat that plays out like real messaging.
{
  const say=document.getElementById('say');
  const draw=()=>{
    if(!say)return;
    const w=say.offsetWidth,h=say.offsetHeight,r=16,th=9,tw=8,tx=w-36;
    const d=`M${r},0 H${w-r} A${r},${r} 0 0 1 ${w},${r} V${h-r} A${r},${r} 0 0 1 ${w-r},${h} H${tx+tw} L${tx+1.5},${h+th-1.2} Q${tx},${h+th+.3} ${tx-1.5},${h+th-1.2} L${tx-tw},${h} H${r} A${r},${r} 0 0 1 0,${h-r} V${r} A${r},${r} 0 0 1 ${r},0 Z`;
    const cp=`path('${d}')`;
    say.querySelector('.glass').style.clipPath=cp;
    const svg=say.querySelector('svg');svg.setAttribute('viewBox',`0 0 ${w} ${h+th}`);
    const p=svg.querySelector('path');p.setAttribute('d',d);
  };
  draw();addEventListener('resize',draw);
  const txt=say&&say.querySelector('.txt');
  if(txt){
    const msgs=["Hi! I'm Yada, your friendly Cardano agent.","Want to swap some ADA? Just ask.","I'll compare pools so you don't have to.","Need USDM? I can swap it for you.","I'll find where your ADA earns most."];
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    (async()=>{
      let i=0;
      await wait(4000);
      for(;;){
        i=(i+1)%msgs.length;
        txt.classList.add('out');await wait(300);
        txt.innerHTML='<span class="dots"><b></b><b></b><b></b></span>';txt.classList.remove('out');draw();
        await wait(880);
        const m=msgs[i];
        txt.innerHTML=[...m].map(c=>'<i class="c">'+c.replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</i>').join('');draw();
        const cs=txt.querySelectorAll('i.c');
        for(const c of cs){c.classList.add('on');await wait(26);}
        await wait(3600);
      }
    })();
  }
  const nav=document.querySelector('.nav');
  const onScroll=()=>{if(!nav)return;const s=nav.classList.contains('small');if(!s&&scrollY>40)nav.classList.add('small');else if(s&&scrollY<10)nav.classList.remove('small');const dk=document.querySelector('.dark');if(dk){const r=dk.getBoundingClientRect(),w=nav.querySelector('.wrap').getBoundingClientRect();nav.classList.toggle('on-dark',r.top<w.bottom&&r.bottom>w.top);}};
  onScroll();addEventListener('scroll',onScroll,{passive:true});addEventListener('load',draw);
  if(document.fonts)document.fonts.ready.then(draw);
  document.querySelectorAll('.kit').forEach(k=>k.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{k.querySelectorAll('[data-tab]').forEach(x=>x.setAttribute('aria-selected',x===b));k.querySelectorAll('[data-panel]').forEach(p=>p.hidden=p.dataset.panel!==b.dataset.tab);})));
  // Copy button on the agent-kit code box: copies the open tab's lines, minus "#" comments.
  document.querySelectorAll('.kit .copy').forEach(btn=>{
    const label=btn.querySelector('span');let t;
    btn.addEventListener('click',async()=>{
      const p=btn.closest('.kit').querySelector('[data-panel]:not([hidden])');if(!p)return;
      const text=p.textContent.split('\n').map(l=>l.trim()).filter(l=>l&&!l.startsWith('#')).join('\n');
      try{await navigator.clipboard.writeText(text);}
      catch{const a=document.createElement('textarea');a.value=text;a.setAttribute('readonly','');a.style.cssText='position:fixed;opacity:0';document.body.appendChild(a);a.select();try{document.execCommand('copy');}finally{a.remove();}}
      btn.classList.add('done');label.textContent='Copied';btn.setAttribute('aria-label','Copied');
      clearTimeout(t);t=setTimeout(()=>{btn.classList.remove('done');label.textContent='Copy';btn.setAttribute('aria-label','Copy command');},1600);
    });
  });
}
{
  const fs=document.querySelector('#how .features');
  if(fs&&'IntersectionObserver' in window){
    const cs=[...fs.querySelectorAll('.feature')];
    const wide=()=>getComputedStyle(fs).gridTemplateColumns.trim().split(/\s+/).length>1;
    const rot=[-1.5,3,-4],sc=[1,.97,.94];
    let mode=wide()?'deck':'rise',left=cs.length,obs;
    const open=c=>{
      if(c.dataset.open)return;c.dataset.open=1;left--;
      void c.offsetWidth;
      const k=mode==='deck'?cs.indexOf(c):0;
      c.style.transition=`transform 1.05s cubic-bezier(.22,.9,.25,1) ${k*110}ms`;
      c.style.transform='';
      const end=()=>{c.style.transition='';};
      c.addEventListener('transitionend',end,{once:true});setTimeout(end,1400);
      if(!left){if(obs)obs.disconnect();setTimeout(()=>cs.forEach(x=>x.style.zIndex=''),1600);}
    };
    if(mode==='deck'){
      const top=cs[1]||cs[0];
      cs.forEach((c,i)=>{
        c.style.transition='none';c.style.zIndex=String(cs.length-i);
        c.style.transform=`translate(${top.offsetLeft-c.offsetLeft}px,${top.offsetTop-c.offsetTop+i*8}px) rotate(${rot[i%3]}deg) scale(${sc[i%3]})`;
      });
      obs=new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting))cs.forEach(open);},{threshold:.35});
      obs.observe(fs);
    }else{
      cs.forEach((c,i)=>{c.style.transition='none';c.style.transform=`translateY(56px) rotate(${i%2?2.5:-2.5}deg) scale(.95)`;});
      obs=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)open(e.target);}),{threshold:.15});
      cs.forEach(c=>obs.observe(c));
    }
    addEventListener('resize',()=>{if(left&&wide()!==(mode==='deck'))cs.forEach(open);},{passive:true});
  }
}
{
  // The example chat in "Safe by design" plays out like real messaging once it
  // scrolls into view: your message, Yada typing, Yada's reply, then the offer.
  // Without JS or without IntersectionObserver it simply shows. It plays even with
  // reduced motion on: it is short, small and plays once.
  const p=document.querySelector('.panel[data-chat]');
  if(p&&'IntersectionObserver' in window){
    const q=s=>p.querySelector(s);
    const you=q('.who.you'),mine=q('.msg.user'),yada=[...p.querySelectorAll('.who')].find(w=>!w.classList.contains('you')),reply=q('.msg.yada'),offer=q('.offer-a'),ok=q('.btn.confirm');
    p.classList.add('chat-play');
    const dots=document.createElement('div');
    dots.className='msg yada typing';dots.setAttribute('aria-hidden','true');dots.innerHTML='<b></b><b></b><b></b>';
    p.appendChild(dots);
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const show=e=>e&&e.classList.add('in');
    const play=async()=>{
      show(you);show(mine);
      await wait(276);
      show(yada);
      dots.style.top=reply.offsetTop+'px';dots.style.left=reply.offsetLeft+'px';
      show(dots);
      await wait(551);
      dots.classList.remove('in');show(reply);
      await wait(243);
      show(offer);
      await wait(176);
      show(ok);
      await wait(331);
      dots.remove();
    };
    const obs=new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting)){obs.disconnect();play();}},{threshold:.6});
    obs.observe(p);
  }
}
// Phone menu: the round button in the nav opens a card of section links;
// a link, a tap outside, Escape or a wider screen closes it.
{
  const btn=document.getElementById('nav-toggle'),drop=document.getElementById('nav-drop'),scrim=document.getElementById('nav-scrim');
  if(btn&&drop&&scrim){
    const set=open=>{
      drop.hidden=scrim.hidden=!open;btn.setAttribute('aria-expanded',open);document.body.classList.toggle('menu-open',open);
      if(open){const w=document.querySelector('.nav .wrap');if(w)drop.style.top=Math.round(w.getBoundingClientRect().bottom+10)+'px';let cur=null;drop.querySelectorAll('a').forEach(a=>{const s=document.querySelector(a.getAttribute('href'));if(s&&s.getBoundingClientRect().top<innerHeight/2)cur=a;});drop.querySelectorAll('a').forEach(a=>a.classList.toggle('on',a===cur));}
    };
    btn.addEventListener('click',()=>set(drop.hidden));
    scrim.addEventListener('click',()=>set(false));
    drop.querySelectorAll('a').forEach(a=>a.addEventListener('click',()=>set(false)));
    addEventListener('keydown',e=>{if(e.key==='Escape'&&!drop.hidden){set(false);btn.focus();}});
    matchMedia('(min-width:901px)').addEventListener('change',e=>{if(e.matches)set(false);});
  }
}
