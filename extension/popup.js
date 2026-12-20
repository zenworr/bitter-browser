const $ = (id) => document.getElementById(id);
const access = $("access"),
  duration = $("duration"),
  hours = $("hours");
duration.onchange = () => {
  $("custom").hidden = duration.value !== "custom";
  if (!$("custom").hidden) hours.focus();
};
let busy = false;
async function update(action = "get", ms) {
  if (busy) return;
  busy = true;
  try {
    const { status, until } = await chrome.runtime.sendMessage({ action, ms });
    access.checked = !!until;
    $("options").hidden = !!until;
    const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    const time = [
      Math.floor(seconds / 3600),
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    $("state").textContent = {
      error: "Disconnected · toggle to retry",
      off: "Off",
      connecting: "Connecting…",
      on: until === -1 ? "On until you turn it off" : `On · ${time} remaining`,
    }[status];
    access.disabled = false;
  } catch {
    access.disabled = true;
    $("state").textContent = "Unavailable · reopen this menu";
  } finally {
    busy = false;
  }
}
access.onchange = () => {
  if (!access.checked) return update("off");
  const val = duration.value;
  if (val === "custom" && !hours.reportValidity()) {
    access.checked = false;
    return;
  }
  update(
    "on",
    val === "-1"
      ? -1
      : Math.round(
          val === "custom"
            ? hours.valueAsNumber * 3600000
            : Number(val) * 60000,
        ),
  );
};
update();
setInterval(() => update(), 1000);
