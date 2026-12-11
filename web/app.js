"use strict";
const $ = id => document.getElementById(id), C = APP_CONFIG;
let token = null, data = null, mode = "in", pending = null, refreshTok = null;
const FOREVER = 4000000000;

/* ---------- tiny helpers ---------- */
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k === "value") e.value = v;
    else if (k.startsWith("on")) e[k] = v;
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  kids.flat().forEach(c => c != null && c !== false && e.append(c));
  return e;
};
const stars = n => { n = Math.round(n || 0); return "★".repeat(n) + "☆".repeat(5 - n) };
const fmt = e => new Date(e * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const dateInput = e => new Date(e * 1000).toLocaleDateString("en-CA");           // YYYY-MM-DD in local time
const startOf = s => Math.floor(new Date(s + "T00:00:00").getTime() / 1000);
const endOf = s => Math.floor(new Date(s + "T23:59:59").getTime() / 1000);
const emails = s => [...new Set(s.split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean))];

/* ---------- theme ---------- */
function paintTheme() { $("theme").textContent = document.documentElement.dataset.theme === "dark" ? "☀ Light" : "☾ Dark" }
$("theme").onclick = () => {
  const d = document.documentElement, n = d.dataset.theme === "dark" ? "light" : "dark";
  d.dataset.theme = n; try { localStorage.setItem("theme", n) } catch { } paintTheme();
};
paintTheme();
document.querySelectorAll("a.contact").forEach(a => { if ((a.getAttribute("href") || "").includes("__CONTACT")) a.hidden = true });

/* ---------- network ---------- */
async function net(url, opts) {
  try { return await fetch(url, opts) }
  catch { throw new Error("Can't reach the server. Check your internet connection and try again.") }
}
async function idp(target, body) {
  const r = await net(`https://cognito-idp.${C.REGION}.amazonaws.com/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": "AWSCognitoIdentityProviderService." + target },
    body: JSON.stringify({ ClientId: C.CLIENT_ID, ...body })
  });
  let j = {}; try { j = await r.json() } catch { }
  if (!r.ok) throw new Error(j.message || "Something went wrong. Please try again.");
  return j;
}
async function api(method, body, query, path = "/feedback", retry = true) {
  let url = path === "/admin" ? C.API_URL.replace(/\/feedback$/, "/admin") : C.API_URL;
  if (query) url += "?" + new URLSearchParams(query);
  const r = await net(url, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) {
    if (retry && await renew()) return api(method, body, query, path, false);
    logout(); throw new Error("Your session expired. Please sign in again.");
  }
  let j = {}; try { j = await r.json() } catch { }
  if (!r.ok) throw new Error(r.status === 429 ? "Too many requests. Wait a moment and try again." : j.error || "Something went wrong. Please try again.");
  return j;
}
const say = (t, ok) => { $("am").textContent = t; $("am").className = "msg " + (ok ? "ok" : "err") };
const nice = m => {
  m = (m || "").replace("PreSignUp failed with error ", "");
  if (m.includes("Incorrect username or password")) return "Incorrect email or password.";
  if (m.includes("already exists")) return "An account with this email already exists. Try signing in.";
  return m;
};

/* ---------- auth ---------- */
function view(w) { ["f1", "f2", "f3"].forEach(i => $(i).hidden = i !== w); $("tabs").hidden = $("links").hidden = w !== "f1"; $("hint").hidden = !(w === "f1" && mode === "up"); say("") }
function keepRefresh(rt) { refreshTok = rt; try { ($("keep").checked ? localStorage : sessionStorage).setItem("rt", rt) } catch { } }
async function renew() {
  if (!refreshTok) return false;
  try {
    const r = await idp("InitiateAuth", { AuthFlow: "REFRESH_TOKEN_AUTH", AuthParameters: { REFRESH_TOKEN: refreshTok } });
    token = r.AuthenticationResult.IdToken; try { sessionStorage.setItem("t", token) } catch { } return true;
  } catch { return false }
}
function tab(m) {
  mode = m;
  [["tIn", "in"], ["tUp", "up"]].forEach(([id, k]) => { const b = $(id); b.className = m === k ? "on" : ""; b.setAttribute("aria-selected", m === k); b.tabIndex = m === k ? 0 : -1 });
  $("go").textContent = m === "in" ? "Sign in" : "Create account"; $("hint").hidden = m === "in";
  $("ah").textContent = m === "in" ? "Welcome back" : "Create your account";
  $("as").textContent = m === "in" ? "Sign in to share course feedback." : "Create an account to get started.";
  $("pw").autocomplete = m === "in" ? "current-password" : "new-password"; say("");
}
$("tIn").onclick = () => tab("in"); $("tUp").onclick = () => tab("up");
function tabKeys(list, pick) {          // arrow-key navigation for any tablist
  list.addEventListener("keydown", e => {
    const t = [...list.querySelectorAll('[role=tab]')], i = t.indexOf(document.activeElement);
    if (i < 0) return;
    const n = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: t.length - 1 }[e.key];
    if (n == null) return;
    e.preventDefault(); const b = t[(n + t.length) % t.length]; b.focus(); pick(b);
  });
}
tabKeys($("tabs"), b => b.click());
$("show").onchange = e => $("pw").type = e.target.checked ? "text" : "password";
$("f1").onsubmit = async e => {
  e.preventDefault(); $("go").disabled = true; say("Please wait…", 1);
  try {
    const email = $("em").value.trim(), password = $("pw").value;
    if (mode === "up") {
      await idp("SignUp", { Username: email, Password: password, UserAttributes: [{ Name: "email", Value: email }] });
      pending = email; view("f2"); say("Check your inbox for the code.", 1);
    } else {
      const r = await idp("InitiateAuth", { AuthFlow: "USER_PASSWORD_AUTH", AuthParameters: { USERNAME: email, PASSWORD: password } });
      keepRefresh(r.AuthenticationResult.RefreshToken); say(""); await start(r.AuthenticationResult.IdToken);
    }
  } catch (x) {
    const m = x.message || "";
    if (m.includes("not confirmed")) {
      try { pending = $("em").value.trim(); await idp("ResendConfirmationCode", { Username: pending }); view("f2"); say("Your email is not verified yet. We sent you a new code.", 1) }
      catch (y) { say(nice(y.message)) }
    } else say(nice(m));
  } finally { $("go").disabled = false }
};
$("f2").onsubmit = async e => {
  e.preventDefault();
  try { await idp("ConfirmSignUp", { Username: pending, ConfirmationCode: $("code").value.trim() }); view("f1"); tab("in"); say("Email verified. You can sign in now.", 1) }
  catch (x) { say(nice(x.message)) }
};
document.querySelectorAll(".back").forEach(b => b.onclick = () => { view("f1"); tab("in") });
$("lForgot").onclick = () => { $("fe").value = $("em").value; $("f3b").hidden = true; $("fc").required = $("fp").required = false; $("f3go").textContent = "Send reset code"; view("f3") };
$("lCode").onclick = () => { pending = $("em").value.trim(); if (!pending) { say("Type your email above first."); return } view("f2"); say("Enter the code we emailed you.", 1) };
$("resend").onclick = async () => { try { await idp("ResendConfirmationCode", { Username: pending }); say("A new code is on its way.", 1) } catch (x) { say(nice(x.message)) } };
$("f3").onsubmit = async e => {
  e.preventDefault(); const em = $("fe").value.trim();
  try {
    if ($("f3b").hidden) { await idp("ForgotPassword", { Username: em }); $("f3b").hidden = false; $("fc").required = $("fp").required = true; $("f3go").textContent = "Set new password"; say("If that account exists, a code is on its way.", 1) }
    else { await idp("ConfirmForgotPassword", { Username: em, ConfirmationCode: $("fc").value.trim(), Password: $("fp").value }); view("f1"); tab("in"); say("Password updated. Please sign in.", 1) }
  } catch (x) { say(nice(x.message)) }
};

async function start(t) {
  token = t; try { sessionStorage.setItem("t", t) } catch { }
  $("auth").hidden = true; $("app").hidden = false; $("out").hidden = false;
  $("view").replaceChildren(skeleton());
  try { data = await api("GET") } catch (x) { logout(); throw x }
  $("role").hidden = false; $("role").textContent = { admin: "Admin", faculty: "Faculty", student: "Student" }[data.role];
  $("who").textContent = data.email; draw();
}
function logout() {
  token = null; data = null; refreshTok = null; staff.reset();
  try { sessionStorage.removeItem("t"); sessionStorage.removeItem("rt"); localStorage.removeItem("rt") } catch { }
  closeModalQuiet();
  $("app").hidden = true; $("auth").hidden = false; $("out").hidden = true; $("role").hidden = true; $("who").textContent = ""; $("pw").value = "";
}
$("out").onclick = logout;
async function refresh() { data = await api("GET"); draw() }
const draw = () => data.role === "student" ? studentView() : staffView();

/* ---------- shared UI pieces ---------- */
function skeleton(n = 3) {
  const g = h("div", { class: "grid", "aria-busy": "true", "aria-label": "Loading" });
  for (let i = 0; i < n; i++) g.append(h("div", { class: "card course" }, h("div", { class: "skel i" }), h("div", { class: "skel t" }), h("div", { class: "skel b" }), h("div", { class: "skel b", style: "width:70%" })));
  return h("div", {}, h("div", { class: "skel h" }), g);
}
function failBox(into, e, retry) {
  into.replaceChildren(h("div", { class: "banner", role: "alert" }, h("span", { text: e.message }), h("button", { class: "btn sec sm", text: "Try again", onclick: retry })));
}
const statusChip = c => {
  const t = c.status === "open" ? (c.closesAt >= FOREVER ? "Open" : "Open until " + fmt(c.closesAt)) : c.status === "upcoming" ? "Opens " + fmt(c.opensAt) : "Closed " + fmt(c.closesAt);
  return h("span", { class: "chip " + c.status, text: t });
};

let lastFocus = null, trap = null, onCancel = null;
function openModal(card, labelId, cancel) {
  const m = $("modal"); closeModalQuiet(); lastFocus = document.activeElement; onCancel = cancel || null;
  card.setAttribute("role", "dialog"); card.setAttribute("aria-modal", "true"); card.setAttribute("aria-labelledby", labelId);
  m.replaceChildren(card); m.hidden = false; document.body.style.overflow = "hidden";
  trap = e => {                                           // Esc closes, Tab stays inside the dialog
    if (e.key === "Escape") { closeModal(); return }
    if (e.key !== "Tab") return;
    const f = [...card.querySelectorAll("button,input,select,textarea,a[href]")].filter(x => !x.disabled && x.tabIndex >= 0 && x.offsetParent !== null);
    if (!f.length) return;
    const a = f[0], z = f[f.length - 1];
    if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus() }
    else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus() }
  };
  document.addEventListener("keydown", trap);
  m.onmousedown = e => { if (e.target === m) closeModal() };
  (card.querySelector("[autofocus]") || card.querySelector("input:not([disabled]),textarea,select,button")).focus();
}
function closeModalQuiet() {
  const m = $("modal"); m.hidden = true; m.replaceChildren(); document.body.style.overflow = "";
  if (trap) document.removeEventListener("keydown", trap); trap = null;
}
function closeModal() {
  const cb = onCancel; onCancel = null; closeModalQuiet();
  if (cb) cb();
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
}
function confirmBox(title, msg, ok) {
  return new Promise(res => {
    const done = v => { onCancel = null; closeModal(); res(v) };
    const c = h("div", { class: "card" }, h("h2", { id: "cb", text: title }), h("p", { class: "mute", text: msg }),
      h("div", { class: "actions" }, h("button", { class: "btn danger", type: "button", text: ok, onclick: () => done(true) }),
        h("button", { class: "btn sec", type: "button", autofocus: true, text: "Cancel", onclick: () => done(false) })));
    openModal(c, "cb", () => res(false));
  });
}

/* accessible 1-5 rating: a radio group with arrow-key support */
function ratingGroup(q, init) {
  let v = init || 0;
  const btns = [1, 2, 3, 4, 5].map(i => h("button", { type: "button", role: "radio", "aria-checked": "false", "aria-label": `${i} out of 5`, tabindex: "-1", text: String(i) }));
  const set = (n, focus) => {
    v = n;
    btns.forEach((b, j) => { b.setAttribute("aria-checked", String(j === n - 1)); b.tabIndex = (n ? j === n - 1 : j === 0) ? 0 : -1; b.classList.toggle("lit", j < n) });
    if (focus) btns[n - 1].focus();
  };
  btns.forEach((b, i) => {
    b.onclick = () => set(i + 1);
    b.onkeydown = e => {
      const to = { ArrowRight: i + 2, ArrowUp: i + 2, ArrowLeft: i, ArrowDown: i, Home: 1, End: 5 }[e.key];
      if (to) { e.preventDefault(); set(Math.min(5, Math.max(1, to)), true) }
    };
  });
  set(v);
  return { get: () => v, node: h("fieldset", { class: "q" }, h("legend", { text: q.label }), h("div", { class: "rate", role: "radiogroup", "aria-label": q.label }, btns)) };
}

/* ---------- student ---------- */
function studentView() {
  const v = $("view"); v.replaceChildren();
  const done = Object.fromEntries(data.items.map(i => [i.courseId, i])), t = data.courses.length;
  const n = data.courses.filter(c => done[c.id]).length;
  v.append(h("h1", { text: t && n === t ? "All courses reviewed. Thank you!" : "Review your courses" }));
  if (!t) {
    v.append(h("div", { class: "card empty" }, h("div", { class: "ic", "aria-hidden": "true", text: "📚" }), h("h2", { text: "No courses available yet" }),
      h("p", { class: "mute", text: "Ask your administrator to add courses and open a feedback period. Courses will appear here when they are available to you." })));
    return;
  }
  const fill = h("i"), bar = h("div", { class: "bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(t), "aria-valuenow": String(n), "aria-label": "Courses reviewed" }, fill);
  v.append(h("div", { class: "card progress" }, h("strong", { text: `${n} of ${t} reviewed` }), bar, h("span", { class: "mute small", text: "One review per course" })));
  setTimeout(() => fill.style.width = 100 * n / t + "%", 60);
  const g = h("div", { class: "grid" });
  data.courses.forEach(c => {
    const d = done[c.id], card = h("div", { class: "card course" }, h("div", { class: "ic", "aria-hidden": "true", text: c.icon }), h("h2", { text: c.title }));
    const acts = h("div", { class: "actions" });
    if (d) {
      card.append(h("div", {}, h("span", { class: "chip ok", text: "Reviewed " }), " ", h("span", { class: "stars", "aria-label": `${d.rating} out of 5`, text: stars(d.rating) })));
      if (c.status === "open") acts.append(
        h("button", { class: "btn sec sm", text: "Edit", onclick: () => reviewModal(c, d) }),
        h("button", { class: "btn danger sm", text: "Withdraw", onclick: () => withdraw(c) }));
    } else {
      card.append(statusChip(c));
      if (c.status === "open") acts.append(h("button", { class: "btn", text: "Write review", onclick: () => reviewModal(c) }));
    }
    if (d) card.append(statusChip(c));
    if (acts.children.length) card.append(acts);
    g.append(card);
  });
  v.append(g);
}
async function withdraw(c) {
  if (!await confirmBox("Withdraw this review?", `Your review of ${c.title} will be deleted. You can write a new one while the feedback window is open.`, "Withdraw review")) return;
  try { await api("DELETE", null, { courseId: c.id }); await refresh() }
  catch (x) { alert(x.message) }
}
function reviewModal(c, mine) {
  const edit = !!mine, groups = data.questions.map(q => ratingGroup(q, mine && mine.scores && mine.scores[q.id]));
  const ta = h("textarea", { maxlength: "1000", "aria-required": "true", placeholder: "What worked well? What should change?" }); ta.value = mine ? mine.comment : "";
  const ck = h("input", { type: "checkbox" }); ck.checked = !!(mine && mine.anonymous);
  const st = h("p", { class: "msg", role: "alert" });
  const send = h("button", { class: "btn", text: edit ? "Save changes" : "Submit review" });
  const form = h("form", { novalidate: true },
    h("div", { class: "scale" }, h("span", { text: "1 = Poor" }), h("span", { text: "5 = Excellent" })),
    groups.map(g => g.node),
    h("label", {}, "Your comments", ta),
    h("label", { class: "chk" }, ck, " Submit anonymously ", h("span", { class: "hint", text: "(your name is hidden from faculty and admins)" })),
    h("div", { class: "actions" }, send, h("button", { class: "btn sec", type: "button", text: "Cancel", onclick: () => closeModal() })), st);
  form.onsubmit = async e => {
    e.preventDefault();
    const scores = {};
    for (let i = 0; i < groups.length; i++) {
      if (!groups[i].get()) { st.className = "msg err"; st.textContent = `Please rate: ${data.questions[i].label}.`; return }
      scores[data.questions[i].id] = groups[i].get();
    }
    if (!ta.value.trim()) { st.className = "msg err"; st.textContent = "Please write a short comment."; ta.focus(); return }
    send.disabled = true; st.className = "msg"; st.textContent = "Saving…";
    try {
      await api(edit ? "PUT" : "POST", { courseId: c.id, scores, comment: ta.value, anonymous: ck.checked });
      closeModal(); if (!edit) boom(); await refresh();
    } catch (x) { st.className = "msg err"; st.textContent = x.message; send.disabled = false }
  };
  openModal(h("div", { class: "card wide" }, h("h2", { id: "rt", text: `${c.icon} ${c.title}` }),
    h("p", { class: "mute small", text: edit ? "Update your review. You can change it until the feedback window closes." : "How would you rate this course?" }), form), "rt");
}

/* ---------- faculty and admin ---------- */
const staff = {
  tab: "results", course: "all", from: "", to: "", q: "", items: [], next: null, stats: null, seq: 0,
  reset() { Object.assign(this, { tab: "results", course: "all", from: "", to: "", q: "", items: [], next: null, stats: null }) }
};
const ctitle = id => (data.courses.find(c => c.id === id) || {}).title || id;

function staffView() {
  const v = $("view"), admin = data.role === "admin"; v.replaceChildren();
  const top = h("div", { class: "top" }, h("div", {}, h("h1", { text: admin ? "Feedback overview" : "Your courses" }),
    h("p", { class: "mute", text: admin ? "Live results across all courses." : "Results for the courses you teach. Anonymous reviews never show names." })));
  if (staff.tab === "results" && data.courses.length)
    top.append(h("div", { class: "actions noprint" }, h("button", { class: "btn sec", text: "Print report", onclick: () => window.print() }), h("button", { class: "btn sec", text: "Download CSV", onclick: csv })));
  v.append(top);
  if (admin) {
    const tl = h("div", { class: "mainTabs noprint", role: "tablist", "aria-label": "Admin sections" },
      [["results", "Results"], ["courses", "Courses"]].map(([k, l]) => h("button", { role: "tab", "aria-selected": String(staff.tab === k), tabindex: staff.tab === k ? "0" : "-1", text: l, onclick: () => { staff.tab = k; staffView() } })));
    tabKeys(tl, b => b.click()); v.append(tl);
  }
  v.append(h("div", { id: "pane" }));
  (staff.tab === "courses" && admin ? coursesPane : resultsPane)();
}

async function resultsPane() {
  const p = $("pane"), my = ++staff.seq;
  if (!data.courses.length) {
    p.replaceChildren(h("div", { class: "card empty", style: "margin-top:20px" }, h("div", { class: "ic", "aria-hidden": "true", text: "📊" }), h("h2", { text: "No courses yet" }),
      h("p", { class: "mute", text: data.role === "admin" ? "Open the Courses tab to add courses or load the sample set." : "You are not assigned to any course. Ask an administrator to add your email to a course." })));
    return;
  }
  p.replaceChildren(skeleton(2));
  try { [staff.stats] = await Promise.all([api("GET", null, { view: "stats" }), listPage(true)]) }
  catch (e) { if (my === staff.seq && token) failBox(p, e, resultsPane); return }
  if (my !== staff.seq) return;
  p.replaceChildren(h("p", { class: "printonly" }, `Report generated ${new Date().toLocaleString()} for ${data.email}`), statsBlock(), listBlock());
  fillList();
}

function statsBlock() {
  const s = staff.stats, box = h("div", {});
  const cards = h("div", { class: "stats" });
  [["Total responses", s.total, 0, ""], ["Average rating", s.avg || 0, 1, " / 5"], ["Satisfied (4-5 stars)", s.satisfied, 0, "%"]].forEach(([l, val, dec, suf]) => {
    const n = h("strong", { text: "0" }); cards.append(h("div", { class: "card stat" }, n, h("span", { class: "mute small", text: l }))); count(n, val, dec, suf);
  });
  box.append(cards);

  const sent = s.sentiment || {}, order = ["positive", "neutral", "mixed", "negative"], tot = order.reduce((a, k) => a + (sent[k] || 0), 0);
  const sc = h("div", { class: "card" }, h("h2", { text: "What students are saying" }), h("p", { class: "mute small", text: "Comments are classified automatically by Amazon Comprehend." }));
  if (tot) {
    sc.append(h("div", { class: "seg", role: "img", "aria-label": order.map(k => `${sent[k] || 0} ${k}`).join(", ") }, order.filter(k => sent[k]).map(k => h("i", { class: "s-" + k, style: `width:${100 * sent[k] / tot}%` }))),
      h("div", { class: "legend" }, order.map(k => h("span", { class: "s-" + k, text: `${k[0].toUpperCase() + k.slice(1)} ${sent[k] || 0} (${Math.round(100 * (sent[k] || 0) / tot)}%)` }))));
  } else sc.append(h("p", { class: "mute", text: "No analysed comments yet." }));
  box.append(sc);

  const per = h("div", { class: "card", style: "margin-top:20px" }, h("h2", { text: "Rating by course" }));
  data.courses.forEach(c => {
    const d = s.perCourse[c.id] || { count: 0, questions: {} }, f = h("i");
    per.append(h("div", { class: "row" }, h("span", { text: c.icon + " " + c.title }), h("div", { class: "bar" }, f), h("span", { class: "mute small", text: d.count ? `${d.avg.toFixed(1)} (${d.count})` : "No data" })));
    setTimeout(() => f.style.width = (d.avg || 0) * 20 + "%", 60);
    if (d.count) {
      const qs = h("details", { class: "qs" }, h("summary", { text: "Question breakdown" }));
      data.questions.forEach(q => { const val = d.questions[q.id]; if (val == null) return; const bf = h("i"); qs.append(h("div", { class: "qrow" }, h("span", { text: q.label }), h("div", { class: "bar" }, bf), h("span", { text: val.toFixed(1) }))); setTimeout(() => bf.style.width = val * 20 + "%", 60) });
      if (qs.children.length > 1) per.append(qs);
    }
  });
  box.append(per);

  const tr = h("div", { class: "card", style: "margin-top:20px" }, h("h2", { text: "Average rating over time" }));
  tr.append(s.trend.length >= 2 ? trendSvg(s.trend) : h("p", { class: "mute", text: "A trend line appears once reviews arrive on at least two different days." }));
  box.append(tr);
  return box;
}
function trendSvg(tr) {
  const W = 640, H = 190, L = 34, R = 12, T = 12, B = 26, ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", `0 0 ${W} ${H}`); s.setAttribute("class", "trend"); s.setAttribute("role", "img");
  s.setAttribute("aria-label", `Average rating per day across ${tr.length} days. Latest day ${tr[tr.length - 1].date}: ${tr[tr.length - 1].avg} out of 5.`);
  const mk = (n, a, t) => { const e = document.createElementNS(ns, n); for (const k in a) e.setAttribute(k, a[k]); if (t != null) e.textContent = t; s.append(e); return e };
  const x = i => L + i * (W - L - R) / (tr.length - 1), y = v => T + (5 - v) * (H - T - B) / 4;
  for (let g = 1; g <= 5; g++) { mk("line", { x1: L, x2: W - R, y1: y(g), y2: y(g), class: "g" }); mk("text", { x: L - 8, y: y(g) + 4, "text-anchor": "end" }, g) }
  mk("polyline", { class: "ln", points: tr.map((d, i) => `${x(i)},${y(d.avg)}`).join(" ") });
  tr.forEach((d, i) => { const c = mk("circle", { class: "pt", cx: x(i), cy: y(d.avg), r: 4 }); const t = document.createElementNS(ns, "title"); t.textContent = `${d.date}: ${d.avg} average from ${d.count} response${d.count > 1 ? "s" : ""}`; c.append(t) });
  mk("text", { x: L, y: H - 6 }, tr[0].date); mk("text", { x: W - R, y: H - 6, "text-anchor": "end" }, tr[tr.length - 1].date);
  return s;
}

async function listPage(reset) {
  const q = { view: "list", courseId: staff.course, limit: 25 };
  if (staff.from) q.from = startOf(staff.from); if (staff.to) q.to = endOf(staff.to);
  if (!reset && staff.next) q.next = staff.next;
  const r = await api("GET", null, q);
  staff.items = reset ? r.items : staff.items.concat(r.items); staff.next = r.next;
}
function listBlock() {
  const feed = h("div", { class: "card", style: "margin-top:20px" }, h("h2", { text: "All feedback" }));
  const reload = async () => {
    $("list").replaceChildren(h("div", { class: "skel b" }), h("div", { class: "skel b" }), h("div", { class: "skel b" }));
    try { await listPage(true); fillList() } catch (e) { failBox($("list"), e, reload) }
  };
  const sel = h("select", { id: "fc2", onchange: e => { staff.course = e.target.value; reload() } },
    [{ id: "all", title: "All courses" }, ...data.courses].map(c => h("option", { value: c.id, text: c.title, selected: c.id === staff.course })));
  const from = h("input", { type: "date", value: staff.from, onchange: e => { staff.from = e.target.value; reload() } });
  const to = h("input", { type: "date", value: staff.to, onchange: e => { staff.to = e.target.value; reload() } });
  const q = h("input", { type: "search", value: staff.q, placeholder: "Search comments or names", oninput: e => { staff.q = e.target.value; fillList() } });
  feed.append(h("div", { class: "tools noprint" }, h("label", {}, "Course", sel), h("label", {}, "From", from), h("label", {}, "To", to), h("label", {}, "Search", q)),
    h("p", { id: "count", class: "mute small", role: "status" }), h("div", { id: "list" }),
    h("div", { class: "actions noprint", style: "margin-top:14px" }, h("button", { id: "more", class: "btn sec", text: "Load more", onclick: loadMore })));
  return feed;
}
async function loadMore() {
  const b = $("more"); b.disabled = true;
  try { await listPage(false); fillList() } catch (e) { alert(e.message) } finally { b.disabled = false }
}
function fillList() {
  const list = $("list"); if (!list) return;
  const q = staff.q.trim().toLowerCase();
  const items = staff.items.filter(i => !q || (i.comment + " " + i.who + " " + ctitle(i.courseId)).toLowerCase().includes(q));
  list.replaceChildren(...items.map(i => {
    const sc = data.questions.filter(x => i.scores && i.scores[x.id]).map(x => `${x.label.split(" ")[0]} ${i.scores[x.id]}`).join(" · ");
    return h("div", { class: "item" },
      h("div", {}, h("strong", { text: ctitle(i.courseId) + "  " }), h("span", { class: "stars", "aria-label": `${i.rating} out of 5`, text: stars(i.rating) }), " ",
        i.sentiment ? h("span", { class: "tag s-" + i.sentiment, text: i.sentiment }) : null),
      h("div", { class: "mute small", text: `${i.who} · ${new Date(i.createdAt * 1000).toLocaleString()}${i.updatedAt ? " (edited)" : ""}` }),
      sc ? h("div", { class: "mute small", text: sc }) : null, h("p", { text: i.comment }));
  }));
  if (!items.length) list.append(h("p", { class: "mute", text: staff.items.length ? "No feedback matches your search." : "No feedback here yet." }));
  $("count").textContent = `Showing ${items.length}${q ? " matching" : ""} of ${staff.items.length} loaded` + (staff.next ? ". More available." : ".");
  $("more").hidden = !staff.next;
}
function csv() {
  const safe = s => { s = String(s == null ? "" : s); return /^[=+\-@\t\r]/.test(s) ? "'" + s : s };   // blocks spreadsheet formula injection
  const q = s => '"' + String(s).replace(/"/g, '""') + '"', qs = data.questions;
  const rows = [["Course", "Overall", ...qs.map(x => x.label), "Sentiment", "From", "Date", "Comment"],
    ...staff.items.map(i => [safe(ctitle(i.courseId)), i.rating, ...qs.map(x => (i.scores || {})[x.id] ?? ""), i.sentiment || "", safe(i.who), new Date(i.createdAt * 1000).toISOString(), safe(i.comment)])];
  const a = h("a", { href: URL.createObjectURL(new Blob([rows.map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" })), download: "feedback.csv" });
  document.body.append(a); a.click(); a.remove();
}

/* ---------- admin: courses and enrollment ---------- */
function coursesPane() {
  const p = $("pane"); p.replaceChildren();
  p.append(h("div", { class: "top", style: "margin-top:16px" }, h("div", {}, h("h2", { text: "Courses" }),
    h("p", { class: "mute small", text: "Set feedback windows, assign faculty and choose who can review each course." })),
    h("button", { class: "btn", text: "Add course", onclick: () => courseModal() })));
  if (!data.courses.length) {
    p.append(h("div", { class: "card empty", style: "margin-top:16px" }, h("div", { class: "ic", "aria-hidden": "true", text: "🎓" }), h("h2", { text: "No courses yet" }),
      h("p", { class: "mute", text: "Load the five sample courses to try the app, or add your own." }),
      h("button", { class: "btn", text: "Load sample courses", onclick: async e => { e.target.disabled = true; try { await api("POST", { action: "seed" }, null, "/admin"); await refresh() } catch (x) { alert(x.message); e.target.disabled = false } } })));
    return;
  }
  const g = h("div", { class: "grid" });
  data.courses.forEach(c => g.append(h("div", { class: "card course" },
    h("div", { class: "crow" }, h("div", { class: "ic", "aria-hidden": "true", text: c.icon }), h("div", { class: "grow" }, h("h2", { text: c.title }), h("span", { class: "mute small", text: c.id }))),
    h("div", {}, statusChip(c)),
    h("div", { class: "mute small", text: `Window: ${fmt(c.opensAt)} to ${c.closesAt >= FOREVER ? "no end" : fmt(c.closesAt)}` }),
    h("div", { class: "mute small", text: "Who can review: " + (c.audience === "list" ? "enrolled students only" : "all students") }),
    h("div", { class: "mute small", text: "Faculty: " + (c.faculty.length ? c.faculty.join(", ") : "none assigned") }),
    h("div", { class: "actions" }, h("button", { class: "btn sec sm", text: "Edit", onclick: () => courseModal(c) }),
      c.audience === "list" ? h("button", { class: "btn sec sm", text: "Enrollment", onclick: () => enrollModal(c) }) : null,
      h("button", { class: "btn danger sm", text: "Delete", onclick: () => delCourse(c) })))));
  p.append(g);
}
async function delCourse(c) {
  if (!await confirmBox("Delete this course?", `${c.title} will be removed. Courses that already have reviews cannot be deleted; close them instead by changing the end date.`, "Delete course")) return;
  try { await api("POST", { action: "deleteCourse", id: c.id }, null, "/admin"); await refresh() } catch (x) { alert(x.message) }
}
function courseModal(c) {
  const edit = !!c, today = Math.floor(Date.now() / 1000);
  const id = h("input", { type: "text", required: true, pattern: "[a-z0-9\\-]{2,30}", placeholder: "for example ml-101", value: edit ? c.id : "", disabled: edit });
  const title = h("input", { type: "text", required: true, maxlength: "80", value: edit ? c.title : "" });
  const icon = h("input", { type: "text", maxlength: "4", value: edit ? c.icon : "📘" });
  const fac = h("textarea", { placeholder: "teacher@vit.edu (one per line)" }); fac.value = edit ? c.faculty.join("\n") : ""; fac.style.minHeight = "70px";
  const aud = h("select", {}, h("option", { value: "all", text: "All students", selected: !edit || c.audience === "all" }), h("option", { value: "list", text: "Only students I enroll", selected: edit && c.audience === "list" }));
  const op = h("input", { type: "date", required: true, value: dateInput(edit ? c.opensAt : today) });
  const cl = h("input", { type: "date", required: true, value: dateInput(edit ? Math.min(c.closesAt, today + 3650 * 86400) : today + 30 * 86400) });
  const st = h("p", { class: "msg", role: "alert" }), save = h("button", { class: "btn", text: "Save course" });
  const form = h("form", {},
    h("div", { class: "two" }, h("label", {}, "Course ID", id), h("label", {}, "Icon (emoji)", icon)), h("label", {}, "Title", title),
    h("label", {}, "Faculty emails ", h("span", { class: "hint", text: "(they see results for this course only)" }), fac),
    h("label", {}, "Who can review", aud),
    h("div", { class: "two" }, h("label", {}, "Feedback opens", op), h("label", {}, "Feedback closes (end of day)", cl)),
    h("div", { class: "actions" }, save, h("button", { class: "btn sec", type: "button", text: "Cancel", onclick: () => closeModal() })), st);
  form.onsubmit = async e => {
    e.preventDefault(); save.disabled = true; st.className = "msg"; st.textContent = "Saving…";
    try {
      await api("POST", { action: "saveCourse", id: id.value.trim().toLowerCase(), title: title.value, icon: icon.value, faculty: emails(fac.value), audience: aud.value, opensAt: startOf(op.value), closesAt: endOf(cl.value) }, null, "/admin");
      closeModal(); await refresh();
    } catch (x) { st.className = "msg err"; st.textContent = x.message; save.disabled = false }
  };
  openModal(h("div", { class: "card wide" }, h("h2", { id: "cm", text: edit ? "Edit course" : "Add course" }), form), "cm");
}
async function enrollModal(c) {
  const body = h("div", {}, h("div", { class: "skel b" })), st = h("p", { class: "msg", role: "alert" });
  const card = h("div", { class: "card wide" }, h("h2", { id: "em2", text: `Enrollment: ${c.title}` }),
    h("p", { class: "mute small", text: "Only students on this list can see and review this course." }), body, st,
    h("div", { class: "actions" }, h("button", { class: "btn sec", type: "button", text: "Close", onclick: () => closeModal() })));
  openModal(card, "em2");
  const act = async (action, list) => {
    st.className = "msg"; st.textContent = "Saving…";
    try { await api("POST", { action, courseId: c.id, emails: list }, null, "/admin"); st.textContent = ""; await load() } catch (x) { st.className = "msg err"; st.textContent = x.message }
  };
  async function load() {
    let r; try { r = await api("GET", null, { view: "enrollments", courseId: c.id }) } catch (x) { failBox(body, x, load); return }
    const ta = h("textarea", { placeholder: "Paste emails separated by commas, spaces or new lines", "aria-label": "Student emails to add" }); ta.style.minHeight = "70px";
    body.replaceChildren(
      h("p", { class: "small", text: `${r.emails.length} enrolled` }),
      h("div", {}, r.emails.map(m => h("span", { class: "pill" }, m, h("button", { type: "button", "aria-label": "Remove " + m, text: "×", onclick: () => act("unenroll", [m]) })))),
      h("label", { style: "margin-top:14px" }, "Add students", ta),
      h("button", { class: "btn", type: "button", text: "Add to course", onclick: () => { const l = emails(ta.value); if (l.length) act("enroll", l) } }));
  }
  load();
}

/* ---------- effects ---------- */
function count(node, to, dec, suf) {
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) { node.textContent = to.toFixed(dec) + suf; return }
  const t0 = performance.now(); (function f(n) { const p = Math.min(1, (n - t0) / 800); node.textContent = (to * p).toFixed(dec) + suf; if (p < 1) requestAnimationFrame(f) })(t0);
}
function boom() {
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) return;
  const cv = $("fx"), x = cv.getContext("2d"); cv.width = innerWidth; cv.height = innerHeight;
  const cols = ["#047857", "#34d399", "#6ee7b7", "#f59e0b", "#0ea5e9"], ps = Array.from({ length: 120 }, () => ({ x: innerWidth / 2, y: innerHeight / 2, vx: (Math.random() - .5) * 15, vy: Math.random() * -13 - 3, c: cols[Math.floor(Math.random() * 5)], s: 5 + Math.random() * 6 }));
  let n = 0; (function f() { x.clearRect(0, 0, cv.width, cv.height); ps.forEach(p => { p.x += p.vx; p.y += p.vy; p.vy += .45; x.fillStyle = p.c; x.fillRect(p.x, p.y, p.s, p.s) }); if (++n < 100) requestAnimationFrame(f); else x.clearRect(0, 0, cv.width, cv.height) })();
}

/* ---------- boot ---------- */
(async () => {
  try {
    refreshTok = localStorage.getItem("rt") || sessionStorage.getItem("rt");
    let t = sessionStorage.getItem("t"); if (!t && refreshTok && await renew()) t = token;
    if (t) await start(t);
  } catch { logout() }
})();
