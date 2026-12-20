const $ = (id) => document.getElementById(id);
const access = $('access'),
  duration = $('duration'),
  hours = $('hours');
duration.onchange = () => {
  $('custom').hidden = duration.value !== 'custom';
  if (!$('custom').hidden) hours.focus();
};
let timer;
function render({ status, until }) {
  clearTimeout(timer);
  access.checked = !!until;
  access.disabled = false;
  $('options').hidden = !!until;
  const state = $('state');
  if (status === 'connecting') {
    state.textContent = 'Connecting…';
    timer = setTimeout(update, 350);
  } else if (status === 'error') state.textContent = 'Disconnected · toggle to retry';
  else if (!until) state.textContent = 'Off';
  else if (until === -1) state.textContent = 'On until you turn it off';
  else {
    const s = Math.ceil((until - Date.now()) / 1000);
    if (s <= 0) return update();
    const time = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) =>
      String(n).padStart(2, '0'),
    );
    state.textContent = `On · ${time.join(':')} remaining`;
    timer = setTimeout(() => render({ status, until }), Math.min(1000, until - Date.now()));
  }
}
let latest = 0;
async function update(action = 'get', ms) {
  clearTimeout(timer);
  const id = ++latest;
  try {
    const data = await chrome.runtime.sendMessage({ action, ms });
    if (id === latest) render(data);
  } catch {
    access.disabled = true;
    $('state').textContent = 'Unavailable · reopen this menu';
  }
}
access.onchange = () => {
  if (!access.checked) return update('off');
  const value = duration.value;
  if (value === 'custom' && !hours.reportValidity()) return void (access.checked = false);
  const minutes = value === 'custom' ? hours.valueAsNumber * 60 : Number(value);
  update('on', minutes === -1 ? -1 : Math.round(minutes * 60000));
};
chrome.storage.onChanged.addListener((changes) => {
  if (changes.debugUntil?.newValue === 0) update();
});
update();
