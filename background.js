// Background service worker: index a site's visible links and titles, save to storage
// Simple depth-1 crawler with sitemap fallback

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;

  if (msg.type === 'INDEX_SITE'){
    const origin = msg.origin;
    console.log('Background: indexing site', origin);
    indexSite(origin, (status) => {
      sendResponse({ status });
      chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: status });
    });
    return true; // will respond asynchronously
  }

  if (msg.type === 'PAGE_LINKS'){
    // Merge page links reported by content scripts into the site index
    mergeIndex(msg.origin, msg.items || []).then(() => {
      sendResponse({ status: 'ok' });
      chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: `Merged ${msg.items.length} page links` });
    }).catch(e => { console.error('mergeIndex failed', e); sendResponse({ status: 'error' }); });
    return true;
  }
});

async function indexSite(origin, progressCb){
  try{
    progressCb('Fetching sitemap...');
    chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: 'Fetching sitemap...' });
    // Try sitemap.xml
    let urls = await fetchSitemap(origin + '/sitemap.xml');
    if (!urls || urls.length === 0){
      progressCb('No sitemap found — crawling homepage');
      chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: 'No sitemap — crawling pages...' });
      urls = await crawlOrigin(origin, 1, 100);
    }
    progressCb(`Found ${urls.length} pages — extracting links`);

    const items = [];
    for (let u of urls.slice(0, 80)){
      try{
        const html = await fetchText(u);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        // extract nav links and headings
        const links = [...doc.querySelectorAll('nav a, a')].map(a => ({ text: (a.innerText||a.getAttribute('aria-label')||a.title||'').trim(), href: new URL(a.getAttribute('href')||'#', u).href }));
        links.forEach(l => { if (l.text && l.href.startsWith(origin)) items.push(l); });
      }catch(e){ console.warn('fetch page failed', u, e); }
    }

    // dedupe by href
    const dedup = Object.values(items.reduce((acc,i)=>{ acc[i.href]=acc[i.href]||i; return acc; }, {}));

    // If we found nothing from sitemap/crawl, try asking open tabs for page links (incremental indexing)
    if (dedup.length === 0) {
      chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: 'No links found — requesting page links from open tabs' });
      const tabLinks = await requestPageLinks(origin);
      tabLinks.forEach(l=>{ if (l.text && l.href && l.href.startsWith(origin)) dedup.push(l); });
    }

    const payload = { origin, indexedAt: Date.now(), items: dedup.slice(0,500) };
    // store in chrome.storage.local under key origin
    await new Promise((res) => chrome.storage.local.set({ ['navIndex:'+origin]: payload }, res));
    progressCb(`Index complete (${dedup.length} items)`);
    chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: `Index complete (${dedup.length} items)` });
    return payload;
  }catch(e){ console.error('Index failed', e); progressCb('Index failed'); chrome.runtime.sendMessage({ type: 'INDEX_PROGRESS', message: 'Index failed' }); }
}

// Merge reported page links into site's stored index
async function mergeIndex(origin, items){
  const key = 'navIndex:'+origin;
  const data = (await new Promise(res => chrome.storage.local.get([key], res)))[key] || { origin, indexedAt: Date.now(), items: [] };
  const map = data.items.reduce((acc,i)=>{ acc[i.href]=i; return acc; }, {});
  items.forEach(i => { if (i.href && !map[i.href]) map[i.href] = i; });
  const merged = Object.values(map).slice(0,500);
  const payload = { origin, indexedAt: Date.now(), items: merged };
  await new Promise(res => chrome.storage.local.set({ [key]: payload }, res));
  return payload;
}

// Ask all open tabs for their page links for the given origin
function requestPageLinks(origin){
  return new Promise((resolve) => {
    chrome.tabs.query({}, (tabs) => {
      const matches = tabs.filter(t => {
        try{ return new URL(t.url).origin === origin; } catch(e){ return false; }
      });
      if (!matches.length) return resolve([]);
      const results = [];
      let remaining = matches.length;
      matches.forEach(tab => {
        chrome.tabs.sendMessage(tab.id, { type: 'REQUEST_PAGE_LINKS' }, (resp) => {
          if (resp && resp.items && resp.items.length){ results.push(...resp.items); }
          remaining--; if (remaining === 0) resolve(results);
        });
      });
    });
  });
}

async function fetchSitemap(url){
  try{
    const res = await fetch(url);
    if (!res.ok) return [];
    const xml = await res.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(xml, 'application/xml');
    const locs = [...doc.querySelectorAll('url > loc')].map(n => n.textContent);
    return locs || [];
  }catch(e){ return []; }
}

async function crawlOrigin(origin, depth=1, limit=100){
  const seen = new Set();
  const q = [origin];
  while(q.length && seen.size < limit){
    const cur = q.shift();
    if (seen.has(cur)) continue;
    seen.add(cur);
    try{
      const html = await fetchText(cur);
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const anchors = [...doc.querySelectorAll('a[href]')].map(a=> new URL(a.getAttribute('href'), cur)).filter(u=>u.origin === origin).map(u=>u.href);
      anchors.slice(0,30).forEach(h=>{ if (!seen.has(h) && q.length < limit) q.push(h); });
    }catch(e){ }
  }
  return Array.from(seen);
}

async function fetchText(u){
  const resp = await fetch(u, { mode: 'cors' });
  if (!resp.ok) throw new Error('fetch failed');
  return await resp.text();
}
