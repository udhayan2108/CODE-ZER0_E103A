document.getElementById("ask").addEventListener("click", () => {
  const query = document.getElementById("query").value;
  console.log('🔔 Popup: sending FIND_LOCATION', query);

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || !tabs[0]) { console.error('No active tab found'); return; }
    chrome.tabs.sendMessage(tabs[0].id, {
      type: "FIND_LOCATION",
      query: query
    }, (response) => {
      if (chrome.runtime.lastError) console.error('sendMessage error:', chrome.runtime.lastError.message);
      else console.log('Popup: message sent, response:', response);
    });
  });
});

// Index site button
const indexBtn = document.getElementById('indexSite');
const status = document.getElementById('status');
indexBtn.addEventListener('click', () => {
  status.textContent = 'Starting site index...';
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || !tabs[0]) { status.textContent = 'No active tab'; return; }
    const url = new URL(tabs[0].url);
    chrome.runtime.sendMessage({ type: 'INDEX_SITE', origin: url.origin }, (resp) => {
      if (chrome.runtime.lastError) {
        console.error('Index request error:', chrome.runtime.lastError.message);
        status.textContent = 'Index request failed';
      } else {
        status.textContent = resp && resp.status ? resp.status : 'Index started';
      }
    });

    // poll for index status
    const key = 'navIndex:'+url.origin;
    const poll = setInterval(()=>{
      chrome.storage.local.get([key], (r)=>{
        if (r && r[key]){ status.textContent = `Indexed ${r[key].items.length} items`; clearInterval(poll); }
      });
    }, 1500);
  });
});

// Listen for progress updates
chrome.runtime.onMessage.addListener((m,sender)=>{
  if (m && m.type === 'INDEX_PROGRESS'){
    status.textContent = m.message;
  }
});
