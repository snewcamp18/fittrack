/* FitTrack cloud sync — Firebase Auth + Cloud Firestore in the Sample Keys project, free (Spark) plan only.
 * Uses the app's globals from index.html (D, KEY, save, render, sheet, closeSheet, toast, esc, actions).
 *
 * Firestore layout, private to the signed-in person (rules: Sample Keys/firestore.rules, FitTrack section):
 *   fittrack/{uid}                 { updated, meta }          settings, handstand level, weigh-ins, check-ins, plan changes
 *   fittrack/{uid}/workouts/{id}   { updated, deleted, w }    one per logged session; deleted ones stay as tombstones
 *
 * The app keeps working from localStorage; this mirrors it. A record is pushed when its contents differ from what
 * was last synced (compared by fingerprint, so no code path in the app has to report its edits), and when two
 * devices change the same record the newer edit wins. Weigh-ins and check-ins from both sides are always kept.
 * The workout in progress (D.active) stays on the device.
 */
(() => {
  const FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
  const cfg = window.FT_FIREBASE_CONFIG;
  const SKEY = KEY + '-sync';
  const META = ['onboarded', 'settings', 'hspu', 'weights', 'checkins', 'plan', 'lastBackup', 'lbaEvenings'];
  let A = null, F = null, auth = null, fs = null, user = null, unsubs = [], timer = null;
  let state = 'loading', detail = '', queue = Promise.resolve();
  // bookkeeping for the signed-in account: fingerprints of what the cloud holds (w: per workout, 'x' = deleted;
  // m: meta) and local edits not yet pushed (pend: per workout, mPend: meta), each with when the edit was made
  let S = blank(null);
  function blank(uid) { return { uid, w: {}, m: null, pend: {}, mPend: null } }
  const loadS = () => { try { S = JSON.parse(localStorage.getItem(SKEY)) || blank(null) } catch (e) { S = blank(null) } };
  const saveS = () => { try { localStorage.setItem(SKEY, JSON.stringify(S)) } catch (e) {} };

  // order-independent fingerprint (Firestore hands maps back with their keys in a different order)
  const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.keys(v).sort().reduce((o, k) => (v[k] === undefined ? o : (o[k] = sorted(v[k]), o)), {}) : v;
  const fp = v => { const s = JSON.stringify(sorted(v)); let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return s.length + ':' + h };
  const clean = v => JSON.parse(JSON.stringify(v ?? null));
  const meta = () => META.reduce((o, k) => (D[k] !== undefined && (o[k] = D[k]), o), {});
  const byDateUnion = (mine, theirs) => {   // weigh-ins / check-ins: one per day, `mine` wins a tie
    const m = new Map((theirs || []).map(x => [x.date, x])); (mine || []).forEach(x => m.set(x.date, x));
    return [...m.values()].sort((a, b) => a.date < b.date ? -1 : 1);
  };

  const metaDoc = () => F.doc(fs, 'fittrack', user.uid);
  const wCol = () => F.collection(fs, 'fittrack', user.uid, 'workouts');
  const wDoc = id => F.doc(fs, 'fittrack', user.uid, 'workouts', id);

  function setState(s, d = '') { state = s; detail = d; paint() }
  function run(fn) {   // one sync job at a time
    queue = queue.then(fn).catch(e => {
      console.error('FitTrack sync:', e);
      const denied = e && e.code === 'permission-denied';
      setState(navigator.onLine ? 'error' : 'offline', denied ? "The cloud database isn't set up for FitTrack yet (its rules need publishing)." : (e && e.message) || String(e));
    });
    return queue;
  }

  /* ---------- noting local edits, pushing them ---------- */
  function scan() {
    const now = Date.now(), seen = new Set();
    for (const w of D.workouts) {
      seen.add(w.id);
      const f = fp(w);
      if (f === S.w[w.id]) delete S.pend[w.id];
      else if (!S.pend[w.id] || S.pend[w.id].f !== f) S.pend[w.id] = { t: now, f };
    }
    for (const id in S.w) if (!seen.has(id) && S.w[id] !== 'x' && !(S.pend[id] && S.pend[id].f === 'x')) S.pend[id] = { t: now, f: 'x' };
    if (D.onboarded) {
      const f = fp(meta());
      if (f === S.m) S.mPend = null;
      else if (!S.mPend || S.mPend.f !== f) S.mPend = { t: now, f };
    }
    saveS();
  }
  async function push() {
    if (!user || !navigator.onLine) return;
    scan();
    const ids = Object.keys(S.pend);
    if (!ids.length && !S.mPend) return;
    setState('syncing');
    for (const id of ids) {
      const p = S.pend[id], w = D.workouts.find(x => x.id === id);
      if (w) await F.setDoc(wDoc(id), { updated: p.t, deleted: false, w: clean(w) });
      else await F.setDoc(wDoc(id), { updated: p.t, deleted: true, w: null });
      S.w[id] = p.f;
      if (S.pend[id] === p) delete S.pend[id];   // unless it was edited again meanwhile
      saveS();
    }
    if (S.mPend) {
      const p = S.mPend;
      await F.setDoc(metaDoc(), { updated: p.t, meta: clean(meta()) });
      S.m = p.f;
      if (S.mPend === p) S.mPend = null;
      saveS();
    }
  }
  const pushNow = () => run(async () => { await push(); if (user) setState(navigator.onLine ? 'synced' : 'offline') });

  /* ---------- taking changes from the cloud ---------- */
  function takeWorkout(id, r) {
    const p = S.pend[id];
    if (p && p.t >= r.updated) return false;   // the edit made here is newer; it gets pushed
    const i = D.workouts.findIndex(x => x.id === id);
    if (r.deleted) { if (i >= 0) D.workouts.splice(i, 1); S.w[id] = 'x' }
    else if (r.w) { if (i >= 0) D.workouts[i] = r.w; else D.workouts.push(r.w); S.w[id] = fp(r.w) }
    delete S.pend[id];
    return true;
  }
  function takeMeta(r) {
    const theirs = r.meta || {}, p = S.mPend;
    if (p && p.t >= r.updated) {   // ours is newer: keep it, but add their weigh-ins and check-ins
      D.weights = byDateUnion(D.weights, theirs.weights); D.checkins = byDateUnion(D.checkins, theirs.checkins);
      return true;
    }
    const keepW = p ? D.weights : [], keepC = p ? D.checkins : [];   // an older edit made here: keep its entries too
    if (!D.onboarded && theirs.onboarded) tab = 'today';   // restored from the welcome screen
    for (const k of META) if (k in theirs) D[k] = theirs[k];
    D.settings = { ...defaults().settings, ...D.settings };
    D.weights = byDateUnion(theirs.weights, keepW); D.checkins = byDateUnion(theirs.checkins, keepC);
    S.m = fp(theirs);
    if (!p) S.mPend = null;
    return true;
  }
  function applied() {
    D.workouts.sort((a, b) => a.at - b.at);
    saveS(); save();
    // don't redraw under a workout or timer in progress; the data is already in place for the next screen
    if (!D.active && typeof P !== 'undefined' && !P) { const y = window.scrollY; render(); window.scrollTo(0, y) }
  }

  function startSync() {
    loadS();
    if (S.uid !== user.uid) {
      // first sync for this account on this device: upload what's here, but where both sides have a record the cloud wins
      S = blank(user.uid);
      for (const w of D.workouts) S.pend[w.id] = { t: 1, f: fp(w) };
      if (D.onboarded) S.mPend = { t: 1, f: fp(meta()) };
      saveS();
    }
    setState(navigator.onLine ? 'syncing' : 'offline');
    let metaSeen = false, workoutsSeen = false;
    const settle = () => { if (metaSeen && workoutsSeen) pushNow() };
    unsubs.push(F.onSnapshot(metaDoc(), snap => run(async () => {
      if (!snap.metadata.hasPendingWrites && snap.exists()) { takeMeta(snap.data()); applied() }
      metaSeen = true; settle();
    }), err => run(() => { throw err })));
    unsubs.push(F.onSnapshot(wCol(), snap => run(async () => {
      let any = false;
      for (const c of snap.docChanges()) if (c.type !== 'removed' && !c.doc.metadata.hasPendingWrites) any = takeWorkout(c.doc.id, c.doc.data()) || any;
      if (any) applied();
      workoutsSeen = true; settle();
    }), err => run(() => { throw err })));
  }
  function stopSync() { unsubs.forEach(u => u()); unsubs = []; clearTimeout(timer) }

  /* ---------- loading Firebase ---------- */
  async function load() {
    if (!cfg) { setState('nosetup'); return }
    if (location.protocol === 'file:') { setState('nosetup', 'file'); return }
    setState(navigator.onLine ? 'loading' : 'offline');
    try {
      // (window.FT_FIREBASE_MOCK lets a local test stand in for Firebase)
      const [app, a, f] = window.FT_FIREBASE_MOCK || await Promise.all(['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map(n => import(FB + n)));
      A = a; F = f;
      const fbApp = app.initializeApp(cfg, 'fittrack');
      // App Check: proves requests come from this app on its real web address (skipped on this computer)
      const siteKey = window.FT_APPCHECK_SITE_KEY;
      if (siteKey && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
        const ac = await import(FB + 'firebase-app-check.js');
        ac.initializeAppCheck(fbApp, { provider: new ac.ReCaptchaEnterpriseProvider(siteKey), isTokenAutoRefreshEnabled: true });
      }
      auth = A.getAuth(fbApp); fs = F.getFirestore(fbApp);
      A.onAuthStateChanged(auth, u => {
        stopSync(); user = u;
        if (u) { closeSheetIfSignIn(); startSync() } else setState('signedout');
      });
    } catch (e) {
      console.warn('FitTrack sync could not load', e);
      setState('offline');
      window.addEventListener('online', load, { once: true });
    }
  }
  window.addEventListener('online', () => { if (user) pushNow() });
  window.addEventListener('offline', () => { if (user) setState('offline') });

  /* ---------- account card (Settings), sign-in sheet ---------- */
  const AUTH_ERRORS = {
    'auth/invalid-credential': "That email and password don't match an account.",
    'auth/wrong-password': "That email and password don't match an account.",
    'auth/user-not-found': "That email and password don't match an account.",
    'auth/invalid-email': 'Check the email address.',
    'auth/email-already-in-use': 'There is already an account with that email. Sign in instead.',
    'auth/weak-password': 'Use a password with at least 6 characters.',
    'auth/missing-password': 'Enter your password.',
    'auth/network-request-failed': "You're offline. Connect to the internet and try again.",
    'auth/popup-blocked': 'The Google window was blocked. Allow pop-ups, or use email and password.',
    'auth/unauthorized-domain': "This web address isn't on the Firebase list of allowed domains.",
    'auth/too-many-requests': 'Too many attempts. Wait a minute and try again.',
  };
  const authMsg = e => AUTH_ERRORS[e && e.code] || (e && e.message) || 'Something went wrong.';

  function cardHTML() {
    if (state === 'nosetup') return `<h2>☁️ Cloud backup</h2><p class="muted small">${detail === 'file' ? 'Open FitTrack from its web address to sign in.' : "Sync isn't set up in this copy of FitTrack."}</p>`;
    if (!auth) return `<h2>☁️ Cloud backup</h2><p class="muted small">${state === 'offline' ? "You're offline. Sign-in becomes available when you reconnect." : 'Connecting…'}</p>`;
    if (!user) return `<h2>☁️ Cloud backup</h2>
      <p class="muted small">Sign in to keep your history safe in the cloud and on every device you sign in on. It's the same account as Sample Keys.</p>
      <button class="primary wide" data-act="syncSignIn">Sign in</button>`;
    const label = { syncing: 'Syncing…', synced: '✓ Everything is backed up.', offline: "You're offline. Changes sync when you reconnect.", error: 'Sync hit a problem: ' + esc(detail), loading: 'Connecting…' }[state] || '';
    return `<h2>☁️ Cloud backup</h2>
      <p class="muted small">Signed in as <b>${esc(user.email || user.displayName || 'you')}</b></p>
      <p class="small ${state === 'error' ? 'err' : state === 'synced' ? 'hint' : 'muted'}">${label}</p>
      <div class="row"><button data-act="syncNow">Sync now</button><button class="ghost" data-act="syncSignOut">Sign out</button></div>
      <button class="link" data-act="syncDelete" style="color:var(--danger)">Delete my FitTrack cloud data…</button>`;
  }
  function paint() {
    const c = document.getElementById('syncCard'); if (c) c.innerHTML = cardHTML();
    const b = document.getElementById('obSync'); if (b) b.hidden = !auth || !!user;
  }
  function signInSheet() {
    sheet(`<div data-owner="signin"><h2>Sign in</h2>
      <p class="muted small">Your history is kept in the cloud and on every device you sign in on. Same account as Sample Keys.</p>
      <button class="wide" data-act="syncGoogle" style="margin-top:12px">Continue with Google</button>
      <p class="muted small" style="text-align:center;margin-top:12px">or use email</p>
      <input id="syEmail" type="email" placeholder="Email" autocomplete="email" inputmode="email" style="margin-top:8px">
      <input id="syPass" type="password" placeholder="Password (6+ characters)" autocomplete="current-password" style="margin-top:8px">
      <p class="small" id="syErr" style="color:var(--danger);margin-top:8px"></p>
      <div class="row end"><button class="link" data-act="syncReset" style="margin-right:auto">Forgot password?</button><button class="ghost" data-act="syncUp">Create account</button><button class="primary" data-act="syncIn">Sign in</button></div></div>`);
  }
  function closeSheetIfSignIn() { if (document.querySelector('#sheetBox [data-owner="signin"]')) closeSheet() }
  const err = m => { const e = document.getElementById('syErr'); if (e) e.textContent = m };
  const guard = async fn => { err(''); try { await fn() } catch (e) { if (e && e.code === 'auth/popup-closed-by-user') return; err(authMsg(e)) } };
  const creds = () => [document.getElementById('syEmail').value.trim(), document.getElementById('syPass').value];

  // stop syncing on this device without touching the cloud (used before erasing this phone's data)
  function forget() {
    stopSync(); S = blank(null); saveS();
    if (auth && user) { user = null; A.signOut(auth).catch(() => {}) }
  }

  Object.assign(actions, {
    syncSignIn() { signInSheet() },
    syncGoogle() { guard(() => A.signInWithPopup(auth, new A.GoogleAuthProvider())) },
    syncIn() { guard(() => A.signInWithEmailAndPassword(auth, ...creds())) },
    syncUp() { guard(() => A.createUserWithEmailAndPassword(auth, ...creds())) },
    syncReset() {
      guard(async () => {
        const em = document.getElementById('syEmail').value.trim(); if (!em) { err('Enter your email first.'); return }
        await A.sendPasswordResetEmail(auth, em); toast('Password reset email sent to ' + em);
      });
    },
    syncNow() { pushNow() },
    async syncSignOut() { forget(); toast('Signed out. Your history stays on this phone.'); paint() },
    async syncDelete() {
      if (!confirm('Delete everything FitTrack has stored in the cloud? Your history stays on this phone, and you will be signed out. Your Sample Keys account is not affected.')) return;
      try {
        stopSync(); setState('syncing');
        for (const d of (await F.getDocs(wCol())).docs) await F.deleteDoc(d.ref);
        await F.deleteDoc(metaDoc());
        forget(); toast('Your FitTrack cloud data is deleted.'); paint();
      } catch (e) { run(() => { throw e }) }
    },
  });

  window.FTSync = {
    // note the edit's time right away (so a change arriving from another device can't overwrite it), push shortly after
    changed() { if (!user) return; scan(); clearTimeout(timer); timer = setTimeout(pushNow, 1500) },
    backedUp: () => !!user && state === 'synced',
    available: () => !!auth,
    cardHTML, forget, paint,
  };
  load();
})();
