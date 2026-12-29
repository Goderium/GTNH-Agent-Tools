(() => {
  try {
    const origin = 'https://gtnh.huijiwiki.com';
    const check = ok => { if (!ok) throw Error('请在 GTNH 的所有页面目录使用，保留重定向，清空结束标题，等待页面加载完成。'); };
    const one = s => document.querySelector(s);
    const all = s => Array.from(document.querySelectorAll(s));
    const clean = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
    const norm = s => s.replace(/[ _]+/g,' ').trim();
    const ns = one('select[name=namespace]')?.value;
    check(location.origin === origin && ['0','16','1000'].includes(ns) && document.readyState !== 'loading');
    const parse = href => {
      const u = new URL(href), q = u.searchParams;
      const page = u.pathname.startsWith('/wiki/') ? decodeURIComponent(u.pathname.slice(6)) : ['/index.php','/w/index.php'].includes(u.pathname) && q.get('title');
      check(u.origin===origin && !u.username && !u.password && /^(特殊:所有页面|特殊:所有頁面|special:allpages|特殊:allpages)$/i.test(page));
      check((q.get('namespace') || '0')===ns && !q.get('to') && ['','0'].includes(q.get('hideredirects')||'') && ['','0'].includes(q.get('invert')||''));
      return q.get('from') || '';
    };
    const from = parse(location.href);
    check(one('input[name=to]')?.value==='' && one('input[name=hideredirects]')?.checked===false && norm(one('input[name=from]').value)===norm(from));
    const url = cursor => origin+'/index.php?'+new URLSearchParams({title:'特殊:所有页面',namespace:ns,from:cursor});
    const items = all('.mw-allpages-chunk > li');
    check(all('.mw-allpages-chunk').length===1 && items.length && !window.__gtnhSaving);
    const rows = items.map(li => {
      const a=li.querySelector('a[title]');
      check(a?.title && li.querySelectorAll('a').length===1);
      const redirect=li.classList.contains('allpagesredirect') || a.classList.contains('mw-redirect');
      return '<li'+(redirect?' class="allpagesredirect"':'')+'><a title="'+clean(a.title)+'">'+clean(a.title)+'</a></li>';
    }).join('');
    const nav = {};
    for (const a of all('.mw-allpages-nav a')) {
      const text=a.textContent.trim();
      const k=/^(下一?页|下一?頁|next\b)/i.test(text)?'next':/^(上一?页|上一?頁|prev(ious)?\b)/i.test(text)?'prev':'';
      const target=parse(a.href);
      check(k && target && target!==from && (!nav[k] || nav[k]===target));
      nav[k]=target;
    }
    check(Boolean(from)===Boolean(nav.prev));
    const links=Object.entries(nav).map(([k,v])=>'<a href="'+clean(url(v))+'">'+(k==='next'?'下一页':'上一页')+'</a>').join('');
    const html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><link rel="canonical" href="'+clean(url(from))+'"></head><body><input name="from" value="'+clean(from)+'"><input name="to" value=""><select name="namespace"><option selected value="'+ns+'"></option></select><div class="mw-allpages-nav">'+links+'</div><ul class="mw-allpages-chunk">'+rows+'</ul></body></html>';
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
    a.download='GTNH-AllPages-'+ns+'-'+Date.now()+'.html';
    window.__gtnhSaving=true;
    a.click();
    setTimeout(()=>{URL.revokeObjectURL(a.href);window.__gtnhSaving=false;if(nav.next) location.assign(url(nav.next));else alert('已到末页，请回面板核对下载结果。');},650);
  } catch(e) { alert(e.message); }
})()
