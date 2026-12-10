// --- FIREBASE CLOUD CONFIGURATION ---
const firebaseConfig = {
  apiKey: "AIzaSyCSWZMLtsbybfGo0ZUaH7UhLVHcokgkhcA",
  authDomain: "vegas-pro-6256c.firebaseapp.com",
  projectId: "vegas-pro-6256c",
  storageBucket: "vegas-pro-6256c.firebasestorage.app",
  messagingSenderId: "943834106696",
  appId: "1:943834106696:web:24169c1adf1d83a815017d"
};

const CLOUD_COLLECTION = 'canasta_saves';
let db = null;
let cloudReady = false;
let cloudSaveTimer = null;

function initFirebase() {
  try {
    if (typeof firebase !== 'undefined') {
      if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
      db = firebase.firestore();
      firebase.auth().signInAnonymously()
        .then(() => {
          cloudReady = true;
          const badge = document.getElementById('autosaveBadge');
          if (badge) badge.textContent = 'CLOUD SYNC ON';
          if (state) syncCurrentGameToCloud();
        })
        .catch(() => {
          const badge = document.getElementById('autosaveBadge');
          if (badge) badge.textContent = 'LOCAL SAVE';
        });
    }
  } catch (e) {
    const badge = document.getElementById('autosaveBadge');
    if (badge) badge.textContent = 'LOCAL SAVE';
  }
}

const SAVE_KEY = 'hand_foot_canasta_vip_v3';
const AUDIO_KEY = 'hand_foot_canasta_sfx_v1';
const AI_TURN_DELAY_MS = 1800; // Natural table pace for AI players
const DRAW_HIGHLIGHT_MS = 7000; // 7-second glow for newly drawn cards
const ROUND_MINIMUMS = [50, 90, 120, 150];
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', '3', 'JOKER'];

const AVATAR_CONFIG = [
  { name: 'You', file: 'user-avatar.png', initials: 'YO' },
  { name: 'Alice', file: 'alice-avatar.png', initials: 'AL' },
  { name: 'Helen (Partner)', file: 'helen-avatar.png', initials: 'HE' },
  { name: 'Frank', file: 'frank-avatar.png', initials: 'FR' }
];

let audioEnabled = true;
try {
  const savedSfx = localStorage.getItem(AUDIO_KEY);
  if (savedSfx !== null) audioEnabled = savedSfx === 'true';
} catch (e) {}

let audioCtx = null;
let state = null;
let selectedIds = new Set();
let newlyDrawnIds = new Set();
let newlyDrawnTimer = null;
let footAlertTimer = null;
let lastClickedCardId = null;
let lastClickTime = 0;
let stagedMelds = [];
let pendingPartnerGoOut = null;
let sortMode = 'rank';
let setupGoalPoints = 10000;

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function teamName(key) {
  if (state && state.teamNames && state.teamNames[key]) return state.teamNames[key];
  return key === 'A' ? 'Team A' : 'Team B';
}

function newSaveId() {
  return `match_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function formatDateShort(isoStr) {
  try {
    const d = new Date(isoStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (e) {
    return 'Today';
  }
}

function syncAudioButton() {
  const btn = document.getElementById('btnAudio');
  if (btn) btn.textContent = audioEnabled ? 'SFX: ON' : 'SFX: OFF';
}

function getMinMeld(round) {
  return ROUND_MINIMUMS[Math.min(Math.max(round - 1, 0), 3)];
}

function formatCardShort(card) {
  if (!card) return '';
  return card.rank === 'JOKER' ? 'Joker ★' : `${card.rank}${card.suit}`;
}

function toggleGoalInputs() {
  const type = document.getElementById('optGoalType').value;
  document.getElementById('rowGoalRounds').style.display = type === 'rounds' ? 'flex' : 'none';
  document.getElementById('rowGoalPoints').style.display = type === 'points' ? 'flex' : 'none';
}

function toggleWildInputs() {
  const wildOn = document.getElementById('optWildBooks').value === 'true';
  const row = document.getElementById('rowReducedDirty');
  if (row) row.style.display = wildOn ? 'flex' : 'none';
}

function adjustGoalPoints(delta) {
  setupGoalPoints = Math.min(50000, Math.max(2000, setupGoalPoints + delta));
  document.getElementById('optGoalPointsLabel').textContent = setupGoalPoints.toLocaleString();
}

function clearNewlyDrawnGlow() {
  newlyDrawnIds.clear();
  clearTimeout(newlyDrawnTimer);
  document.querySelectorAll('.card.newly-drawn').forEach(el => el.classList.remove('newly-drawn'));
}

function playTone(freq, dur = 0.08, type = 'triangle', vol = 0.08) {
  if (!audioEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch (e) {}
}

// Distinct 4-note ascending chime fanfare when any player enters their Foot
function playFootAlertSound() {
  if (!audioEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const now = audioCtx.currentTime;
    const notes = [
      { freq: 523.25, offset: 0.00, dur: 0.14 }, // C5
      { freq: 659.25, offset: 0.11, dur: 0.14 }, // E5
      { freq: 783.99, offset: 0.22, dur: 0.16 }, // G5
      { freq: 1046.5, offset: 0.34, dur: 0.38 }  // C6
    ];
    notes.forEach(n => {
      const osc = audioCtx.createOscillator();
      const osc2 = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc2.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.offset);
      osc2.frequency.setValueAtTime(n.freq * 2, now + n.offset);
      gain.gain.setValueAtTime(0.001, now + n.offset);
      gain.gain.linearRampToValueAtTime(0.11, now + n.offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + n.offset + n.dur);
      osc.connect(gain);
      osc2.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + n.offset);
      osc2.start(now + n.offset);
      osc.stop(now + n.offset + n.dur + 0.02);
      osc2.stop(now + n.offset + n.dur + 0.02);
    });
  } catch (e) {}
}

function showFootAlert(player) {
  const wrap = document.getElementById('footAlertWrap');
  const card = document.getElementById('footAlertCard');
  const kicker = document.getElementById('footAlertKicker');
  const title = document.getElementById('footAlertTitle');
  const sub = document.getElementById('footAlertSub');

  card.className = 'foot-alert-card ' + (player.team === 'A' ? 'foot-team-a' : 'foot-team-b');
  kicker.textContent = `FOOT ALERT • ${teamName(player.team).toUpperCase()}`;
  title.textContent = player.isHuman
    ? 'YOU ARE NOW IN YOUR FOOT!'
    : `${player.name.toUpperCase()} HIT THEIR FOOT!`;
  sub.textContent = player.team === 'A'
    ? 'Your team is pushing to close — lock your books!'
    : 'Opponents are in their Foot — speed up and shed penalty cards!';

  wrap.classList.add('show');
  clearTimeout(footAlertTimer);
  footAlertTimer = setTimeout(dismissFootAlert, 4500);

  if (state) {
    const msg = `${player.name} (${teamName(player.team)}) picked up their FOOT!`;
    state.lastUpdate = msg;
    const logEl = document.getElementById('lastUpdateText');
    if (logEl) logEl.textContent = msg;
  }
}

function dismissFootAlert() {
  clearTimeout(footAlertTimer);
  document.getElementById('footAlertWrap').classList.remove('show');
}

function toggleAudio() {
  audioEnabled = !audioEnabled;
  try {
    localStorage.setItem(AUDIO_KEY, String(audioEnabled));
  } catch (e) {}
  syncAudioButton();
}

// Updates the LAST UPDATE row directly without blocking the top of the table
function showBanner(msg, persistInLog = true) {
  const logEl = document.getElementById('lastUpdateText');
  if (logEl) logEl.textContent = msg;
  if (persistInLog && state) {
    state.lastUpdate = msg;
  }
}

function showEndOverlay(title, subtitle, styleClass, moveHtml = '') {
  const overlay = document.getElementById('endOverlay');
  const card = document.getElementById('endOverlayCard');
  const moveEl = document.getElementById('endOverlayMove');
  card.className = 'end-overlay-card' + (styleClass ? ' ' + styleClass : '');
  document.getElementById('endOverlayTitle').textContent = title;
  document.getElementById('endOverlaySub').textContent = subtitle;
  if (moveHtml) {
    moveEl.innerHTML = moveHtml;
    moveEl.classList.add('show');
  } else {
    moveEl.innerHTML = '';
    moveEl.classList.remove('show');
  }
  overlay.classList.add('open');
}

function dismissEndOverlay() {
  document.getElementById('endOverlay').classList.remove('open');
  openScoreModal();
}

function cardPoints(card) {
  if (card.rank === 'JOKER') return 50;
  if (card.rank === '2' || card.rank === 'A') return 20;
  if (['8', '9', '10', 'J', 'Q', 'K'].includes(card.rank)) return 10;
  if (['4', '5', '6', '7'].includes(card.rank)) return 5;
  if (card.rank === '3') return (card.suit === '♥' || card.suit === '♦') ? -100 : -5;
  return 0;
}

function isWild(card) {
  return card.rank === '2' || card.rank === 'JOKER';
}

function isRed(card) {
  return card.suit === '♥' || card.suit === '♦';
}

function buildShoe(numDecks) {
  const shoe = [];
  let uid = 1;
  for (let d = 0; d < numDecks; d++) {
    for (const suit of SUITS) {
      for (const rank of ['A','2','3','4','5','6','7','8','9','10','J','Q','K']) {
        shoe.push({ id: `c_${uid++}`, rank, suit });
      }
    }
    shoe.push({ id: `c_${uid++}`, rank: 'JOKER', suit: '★' });
    shoe.push({ id: `c_${uid++}`, rank: 'JOKER', suit: '★' });
  }
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
  return shoe;
}

function syncCurrentGameToCloud() {
  if (!cloudReady || !db || !state) return;
  if (!state.saveId) state.saveId = newSaveId();
  if (!state.startedAt) state.startedAt = new Date().toISOString();

  clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(() => {
    const docPayload = {
      saveId: state.saveId,
      teamAName: teamName('A'),
      teamBName: teamName('B'),
      mode: state.numPlayers === 2 ? '1v1' : '2v2',
      scoreA: state.scores.A || 0,
      scoreB: state.scores.B || 0,
      round: state.round || 1,
      startedAt: state.startedAt,
      updatedAt: Date.now(),
      stateJson: JSON.stringify(state)
    };
    db.collection(CLOUD_COLLECTION).doc(state.saveId).set(docPayload)
      .then(() => {
        const badge = document.getElementById('autosaveBadge');
        if (badge) {
          badge.textContent = 'CLOUD SAVED';
          setTimeout(() => { badge.textContent = 'CLOUD SYNC ON'; }, 900);
        }
      })
      .catch(() => {});
  }, 350);
}

function saveGame() {
  try {
    if (!state.saveId) state.saveId = newSaveId();
    if (!state.startedAt) state.startedAt = new Date().toISOString();
    localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    if (!cloudReady) {
      const badge = document.getElementById('autosaveBadge');
      if (badge) {
        badge.textContent = 'SAVED';
        setTimeout(() => { badge.textContent = 'LOCAL SAVE'; }, 900);
      }
    }
  } catch (e) {}
  syncCurrentGameToCloud();
}

function normalizeState(parsed) {
  if (!parsed.saveId) parsed.saveId = newSaveId();
  if (!parsed.startedAt) parsed.startedAt = new Date().toISOString();
  if (!parsed.teamNames) parsed.teamNames = { A: 'Team A', B: 'Team B' };
  if (!parsed.numDecks) parsed.numDecks = parsed.numPlayers + 1;
  if (!parsed.drawCount) parsed.drawCount = 2;
  if (!parsed.goalType) parsed.goalType = 'rounds';
  if (!parsed.goalRounds) parsed.goalRounds = 4;
  if (!parsed.goalPoints) parsed.goalPoints = 10000;
  if (parsed.wildBooksEnabled === undefined) parsed.wildBooksEnabled = false;
  if (parsed.reducedDirtyWithWild === undefined) parsed.reducedDirtyWithWild = false;
  if (!parsed.aiMode) parsed.aiMode = 'casual';
  if (parsed.teams.A.goOutPenalties === undefined) parsed.teams.A.goOutPenalties = 0;
  if (parsed.teams.B.goOutPenalties === undefined) parsed.teams.B.goOutPenalties = 0;
  if (parsed.partnerGoOutApproved === undefined) parsed.partnerGoOutApproved = false;
  return parsed;
}

function loadGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.players && parsed.teams) {
      state = normalizeState(parsed);
      return true;
    }
  } catch (e) {}
  return false;
}

function openSavesModal() {
  document.getElementById('savesModal').classList.add('open');
  refreshSavesList();
}

function closeSavesModal() {
  document.getElementById('savesModal').classList.remove('open');
}

function refreshSavesList() {
  const listEl = document.getElementById('savesList');
  const statusEl = document.getElementById('savesStatusText');

  if (!cloudReady || !db) {
    statusEl.textContent = 'Connecting to Firebase Cloud... Make sure you are online.';
    listEl.innerHTML = '';
    return;
  }

  statusEl.textContent = 'Fetching your saved matches from Firebase Cloud...';
  listEl.innerHTML = '';

  db.collection(CLOUD_COLLECTION).orderBy('updatedAt', 'desc').get()
    .then(snap => {
      if (snap.empty) {
        statusEl.textContent = 'No cloud-saved matches yet. Your current match auto-saves as you play.';
        return;
      }
      statusEl.textContent = `${snap.size} cloud-saved ${snap.size === 1 ? 'match' : 'matches'} found.`;
      snap.forEach(doc => {
        const d = doc.data();
        const isCurrent = state && state.saveId === doc.id;
        const item = document.createElement('div');
        item.className = 'save-item' + (isCurrent ? ' active-save' : '');
        item.innerHTML = `
          <div class="save-info">
            <div class="save-title">
              <span class="save-team-a">${escapeHtml(d.teamAName || 'Team A')}</span>
              <span style="color:var(--text-muted); font-size:0.76rem;">vs.</span>
              <span class="save-team-b">${escapeHtml(d.teamBName || 'Team B')}</span>
              <span class="save-mode-pill">${escapeHtml(d.mode || '2v2')}</span>
              ${isCurrent ? '<span class="save-active-pill">ACTIVE</span>' : ''}
            </div>
            <div class="save-meta">
              <span>Points: <strong>${(d.scoreA || 0).toLocaleString()}</strong> – <strong>${(d.scoreB || 0).toLocaleString()}</strong></span>
              <span>Round <strong>${d.round || 1}</strong></span>
              <span>Started: <strong>${formatDateShort(d.startedAt)}</strong></span>
            </div>
          </div>
          <div class="save-actions">
            <button class="primary" onclick="loadCloudSave('${doc.id}')">${isCurrent ? 'Resume' : 'Load'}</button>
            <button class="danger" onclick="deleteCloudSave('${doc.id}')">Delete</button>
          </div>
        `;
        listEl.appendChild(item);
      });
    })
    .catch(() => {
      statusEl.textContent = 'Could not load cloud saves. Check your connection or Firestore rules.';
    });
}

function loadCloudSave(docId) {
  if (!cloudReady || !db) return;
  db.collection(CLOUD_COLLECTION).doc(docId).get()
    .then(doc => {
      if (!doc.exists) return;
      const d = doc.data();
      const parsed = JSON.parse(d.stateJson);
      state = normalizeState(parsed);
      selectedIds.clear();
      stagedMelds = [];
      pendingPartnerGoOut = null;
      document.getElementById('partnerGoOutModal').classList.remove('open');
      closePartnerHandModal();
      clearNewlyDrawnGlow();
      dismissFootAlert();
      try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch (e) {}
      closeSavesModal();
      render();
      if (!state.players[state.currentPlayer].isHuman && !state.roundOver) {
        setTimeout(runAITurn, AI_TURN_DELAY_MS);
      }
    })
    .catch(() => {
      showBanner('Failed to load cloud save.', false);
    });
}

function deleteCloudSave(docId) {
  if (!cloudReady || !db) return;
  if (!confirm('Delete this saved game from Firebase Cloud?')) return;
  db.collection(CLOUD_COLLECTION).doc(docId).delete()
    .then(() => {
      if (state && state.saveId === docId) {
        state.saveId = newSaveId();
      }
      refreshSavesList();
    })
    .catch(() => {});
}

function startNewMatch() {
  const rawA = document.getElementById('optTeamAName').value.trim();
  const rawB = document.getElementById('optTeamBName').value.trim();
  const numPlayers = parseInt(document.getElementById('optPlayers').value, 10);
  const stackSize = parseInt(document.getElementById('optStackSize').value, 10);
  const numDecks = parseInt(document.getElementById('optDecks').value, 10);
  const drawCount = parseInt(document.getElementById('optDrawCount').value, 10);
  const goalType = document.getElementById('optGoalType').value;
  const goalRounds = parseInt(document.getElementById('optGoalRounds').value, 10);
  const wildBooksEnabled = document.getElementById('optWildBooks').value === 'true';
  const reducedDirtyWithWild = wildBooksEnabled && document.getElementById('optReducedDirty').value === 'true';
  const aiMode = document.getElementById('optAiMode').value;

  state = {
    saveId: newSaveId(),
    startedAt: new Date().toISOString(),
    teamNames: {
      A: rawA || 'Team A',
      B: rawB || 'Team B'
    },
    numPlayers,
    stackSize,
    numDecks,
    drawCount,
    goalType,
    goalRounds,
    goalPoints: setupGoalPoints,
    wildBooksEnabled,
    reducedDirtyWithWild,
    aiMode,
    round: 1,
    scores: { A: 0, B: 0 },
    roundHistory: [],
    roundOver: false,
    matchOver: false,
    lastUpdate: 'Round 1 dealt — Minimum initial meld is 50 pts.'
  };
  closeSetupModal();
  dealRound();
}

function dealRound() {
  const shoe = buildShoe(state.numDecks || (state.numPlayers + 1));
  const players = [];
  for (let i = 0; i < state.numPlayers; i++) {
    const cfg = state.numPlayers === 2
      ? (i === 0 ? AVATAR_CONFIG[0] : AVATAR_CONFIG[1])
      : AVATAR_CONFIG[i];
    const team = (i % 2 === 0) ? 'A' : 'B';
    players.push({
      id: i,
      name: cfg.name,
      avatar: cfg.file,
      initials: cfg.initials,
      isHuman: i === 0,
      team,
      hand: shoe.splice(0, state.stackSize),
      foot: shoe.splice(0, state.stackSize),
      inFoot: false
    });
  }

  const discard = [shoe.pop()];
  state.players = players;
  state.stock = shoe;
  state.discard = discard;
  state.teams = {
    A: { hasInitialMeld: false, melds: {}, goOutPenalties: 0 },
    B: { hasInitialMeld: false, melds: {}, goOutPenalties: 0 }
  };
  state.currentPlayer = 0;
  state.phase = 'draw';
  state.roundOver = false;
  state.partnerGoOutApproved = false;
  state.lastLockedKey = null;
  state.lastUpdate = `Round ${state.round} dealt — Minimum initial meld is ${getMinMeld(state.round)} pts.`;
  selectedIds.clear();
  clearNewlyDrawnGlow();
  dismissFootAlert();
  stagedMelds = [];
  pendingPartnerGoOut = null;
  document.getElementById('partnerGoOutModal').classList.remove('open');
  closePartnerHandModal();

  playTone(440, 0.1);
  saveGame();
  render();
}

function countBooks(teamKey) {
  let clean = 0, dirty = 0, wild = 0;
  const melds = state.teams[teamKey].melds;
  Object.entries(melds).forEach(([rank, cards]) => {
    if (cards.length >= 7) {
      if (rank === 'WILD') {
        wild++;
      } else {
        const hasWild = cards.some(isWild);
        if (hasWild) dirty++; else clean++;
      }
    }
  });
  return { clean, dirty, wild };
}

function requiredBooks() {
  if (state.numPlayers === 4) {
    const dirtyReq = (state.wildBooksEnabled && state.reducedDirtyWithWild) ? 1 : 2;
    return { clean: 2, dirty: dirtyReq };
  }
  return { clean: 1, dirty: 1 };
}

function canGoOut(teamKey) {
  const have = countBooks(teamKey);
  const req = requiredBooks();
  return have.clean >= req.clean && have.dirty >= req.dirty;
}

function checkFootPickup(player) {
  if (!player.inFoot && player.hand.length === 0) {
    player.inFoot = true;
    player.hand = player.foot.splice(0);
    playFootAlertSound();
    showFootAlert(player);
  }
}

function humanAskGoOut() {
  if (state.roundOver || state.currentPlayer !== 0 || state.phase !== 'play' || state.numPlayers !== 4) return;
  const me = state.players[0];
  if (!me.inFoot) {
    showBanner('You must be in your Foot before asking to go out.', false);
    return;
  }

  const helen = state.players[2];
  const allHelenCards = [...helen.hand, ...helen.foot];
  const hasRed3 = allHelenCards.some(c => c.rank === '3' && isRed(c));
  let helenPts = 0;
  allHelenCards.forEach(c => {
    const v = cardPoints(c);
    helenPts += (v < 0 ? Math.abs(v) : v);
  });

  if (!helen.inFoot || hasRed3 || helenPts >= 100) {
    state.partnerGoOutApproved = false;
    playTone(260, 0.15, 'triangle', 0.1);
    const reason = !helen.inFoot
      ? "I'm still in my Hand!"
      : (hasRed3 ? "I'm holding a Red 3!" : `I'm holding ${helenPts} points!`);
    showBanner(`Helen: "Hold off — ${reason}"`);
  } else {
    state.partnerGoOutApproved = true;
    playTone(740, 0.18, 'sine', 0.12);
    showBanner('Helen: "Go for it! You\'re cleared to go out this turn!"');
  }
  saveGame();
  render();
}

function openPartnerHandModal() {
  if (!state || state.numPlayers !== 4 || !state.players[2]) return;
  const helen = state.players[2];
  const zone = helen.inFoot ? 'Foot' : 'Hand';
  let penPts = 0;
  helen.hand.forEach(c => {
    const v = cardPoints(c);
    penPts += (v < 0 ? Math.abs(v) : v);
  });

  document.getElementById('partnerHandTitle').textContent = `${helen.name} — Current ${zone}`;
  document.getElementById('partnerHandMeta').innerHTML =
    `Holding <strong>${helen.hand.length} ${helen.hand.length === 1 ? 'card' : 'cards'}</strong> in ${zone}` +
    (helen.inFoot ? '' : ` &bull; Foot remaining: <strong>${helen.foot.length}</strong>`) +
    ` &bull; Current ${zone} Penalty Risk: <strong style="color:#ff8a80;">-${penPts} pts</strong>`;

  const container = document.getElementById('partnerHandCards');
  container.innerHTML = '';
  if (helen.hand.length === 0) {
    container.innerHTML = '<span style="font-size:0.8rem; color:var(--text-muted);">No cards in hand.</span>';
  } else {
    const sorted = [...helen.hand].sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank));
    sorted.forEach(c => container.appendChild(createCardEl(c, false)));
  }

  document.getElementById('partnerHandModal').classList.add('open');
}

function closePartnerHandModal() {
  const el = document.getElementById('partnerHandModal');
  if (el) el.classList.remove('open');
}

function promptPartnerGoOut(action) {
  pendingPartnerGoOut = action;
  const me = state.players[0];
  let myPts = 0;
  [...me.hand, ...me.foot].forEach(c => {
    const v = cardPoints(c);
    myPts += (v < 0 ? Math.abs(v) : v);
  });
  const zoneText = me.inFoot
    ? `your Foot (${me.hand.length} ${me.hand.length === 1 ? 'card' : 'cards'})`
    : `your Hand (${me.hand.length}) + Foot (${me.foot.length})`;

  document.getElementById('partnerGoOutMsg').innerHTML =
    `Helen is ready to end the round:<br><strong>${escapeHtml(action.finalMoveDesc)}</strong>`;
  document.getElementById('partnerGoOutRisk').innerHTML =
    `You are currently holding <strong>-${myPts} pts</strong> in ${zoneText}.`;

  playTone(660, 0.14, 'sine', 0.1);
  saveGame();
  render();
  document.getElementById('partnerGoOutModal').classList.add('open');
}

function resolvePartnerGoOut(approved) {
  const action = pendingPartnerGoOut;
  pendingPartnerGoOut = null;
  document.getElementById('partnerGoOutModal').classList.remove('open');
  if (!action || state.roundOver) return;

  const p = state.players[state.currentPlayer];
  if (approved) {
    if (action.type === 'meld') {
      const ids = new Set(action.cards.map(c => c.id));
      p.hand = p.hand.filter(c => !ids.has(c.id));
      addCardsToTeamMeld(p.team, action.rank, action.cards);
    } else if (action.type === 'discard') {
      const idx = p.hand.findIndex(c => c.id === action.card.id);
      if (idx !== -1) {
        const [disc] = p.hand.splice(idx, 1);
        state.discard.push(disc);
      }
    }
    endRound(p.team, p.name, action.finalMoveDesc);
  } else {
    showBanner(`You asked Helen to hold off — she's keeping her last card so you can dump points!`);
    nextTurn();
  }
}

function validateGoOutOrPenalize() {
  if (!canGoOut('A')) {
    const req = requiredBooks();
    state.teams.A.goOutPenalties = (state.teams.A.goOutPenalties || 0) + 100;
    selectedIds.clear();
    playTone(170, 0.28, 'sawtooth', 0.1);
    showBanner(`PENALTY (-100 pts)! Turn forfeited — need ${req.clean} Clean & ${req.dirty} Dirty books to go out.`);
    nextTurn();
    return false;
  }
  if (state.numPlayers === 4 && !state.partnerGoOutApproved) {
    state.teams.A.goOutPenalties = (state.teams.A.goOutPenalties || 0) + 100;
    selectedIds.clear();
    playTone(170, 0.28, 'sawtooth', 0.1);
    showBanner('PENALTY (-100 pts)! Turn forfeited — click "GO OUT?" to get Helen\'s approval first.');
    nextTurn();
    return false;
  }
  return true;
}

function humanDrawStock() {
  if (state.roundOver || state.currentPlayer !== 0 || state.phase !== 'draw') return;
  const p = state.players[0];
  const count = state.drawCount || 2;
  clearNewlyDrawnGlow();
  for (let i = 0; i < count && state.stock.length > 0; i++) {
    const drawn = state.stock.pop();
    p.hand.push(drawn);
    newlyDrawnIds.add(drawn.id);
  }
  newlyDrawnTimer = setTimeout(clearNewlyDrawnGlow, DRAW_HIGHLIGHT_MS);
  state.phase = 'play';
  playTone(520, 0.07);
  saveGame();
  render();
}

function humanTakeDiscard() {
  if (state.roundOver || state.currentPlayer !== 0 || state.phase !== 'draw') return;
  if (state.discard.length === 0) return;
  const top = state.discard[state.discard.length - 1];
  if (top.rank === '3' || isWild(top)) {
    showBanner('Cannot pick up a 3 or Wild from Discard.', false);
    return;
  }
  const p = state.players[0];
  const naturals = p.hand.filter(c => c.rank === top.rank);
  if (naturals.length < 2) {
    showBanner(`Need 2 natural ${top.rank}s in hand to take the Discard Pile.`, false);
    return;
  }
  clearNewlyDrawnGlow();
  const takeCount = Math.min(7, state.discard.length);
  const taken = state.discard.splice(state.discard.length - takeCount, takeCount);
  const topCard = taken.pop();
  const matchIds = [naturals[0].id, naturals[1].id];
  const usedNaturals = [];
  p.hand = p.hand.filter(c => {
    if (matchIds.includes(c.id)) { usedNaturals.push(c); return false; }
    return true;
  });
  const newSet = [...usedNaturals, topCard];
  p.hand.push(...taken);

  if (state.teams.A.hasInitialMeld) {
    addCardsToTeamMeld('A', top.rank, newSet);
  } else {
    stagedMelds.push({ rank: top.rank, cards: newSet });
  }
  state.phase = 'play';
  state.lastUpdate = `You picked up the Discard Pile with ${top.rank}s.`;
  playTone(580, 0.1);
  saveGame();
  render();
}

function addCardsToTeamMeld(teamKey, rank, cards) {
  const team = state.teams[teamKey];
  const beforeLen = team.melds[rank] ? team.melds[rank].length : 0;
  if (!team.melds[rank]) team.melds[rank] = [];
  team.melds[rank].push(...cards);
  if (beforeLen < 7 && team.melds[rank].length >= 7) {
    state.lastLockedKey = `${teamKey}_${rank}`;
    playTone(784, 0.22, 'sine', 0.12);
    if (rank === 'WILD') {
      showBanner(`${teamName(teamKey)} locked a WILD BOOK (+1,500)!`);
    } else {
      const isClean = !team.melds[rank].some(isWild);
      showBanner(`${teamName(teamKey)} locked a ${isClean ? 'CLEAN (+500)' : 'DIRTY (+300)'} Book of ${rank}s!`);
    }
  }
}

function humanMeldSelected() {
  if (state.roundOver || state.currentPlayer !== 0 || state.phase !== 'play') return;
  const p = state.players[0];
  const chosen = p.hand.filter(c => selectedIds.has(c.id));
  if (chosen.length === 0) return;

  if (chosen.some(c => c.rank === '3')) {
    showBanner('3s cannot be melded — discard them!', false);
    return;
  }

  const naturals = chosen.filter(c => !isWild(c));
  const wilds = chosen.filter(isWild);
  const team = state.teams.A;
  let rank = null;

  if (naturals.length === 0) {
    if (!state.wildBooksEnabled) {
      showBanner('Every meld requires natural cards (Wild Card Books are Off).', false);
      return;
    }
    rank = 'WILD';
    const existingWild = team.melds['WILD'] || [];
    if (existingWild.length === 0 && chosen.length < 3) {
      showBanner('A new Wild Card Book requires at least 3 wild cards.', false);
      return;
    }
  } else {
    rank = naturals[0].rank;
    if (!naturals.every(c => c.rank === rank)) {
      showBanner('Selected natural cards must share the same rank.', false);
      return;
    }
    const existing = team.melds[rank] || [];
    const totalNat = existing.filter(c => !isWild(c)).length + naturals.length;
    const totalWild = existing.filter(isWild).length + wilds.length;

    if (totalNat <= totalWild) {
      showBanner('Melds must always have more natural cards than wilds.', false);
      return;
    }
    if (existing.length === 0 && chosen.length < 3) {
      showBanner('A new meld requires at least 3 cards.', false);
      return;
    }
  }

  if (team.hasInitialMeld && p.inFoot && chosen.length === p.hand.length) {
    if (!validateGoOutOrPenalize()) return;
  }

  p.hand = p.hand.filter(c => !selectedIds.has(c.id));
  selectedIds.clear();

  if (team.hasInitialMeld) {
    addCardsToTeamMeld('A', rank, chosen);
    checkFootPickup(p);
    if (p.inFoot && p.hand.length === 0) {
      const meldLabel = rank === 'WILD' ? 'Wilds' : `${rank}s`;
      endRound('A', p.name, `Melded final ${chosen.length === 1 ? 'card' : 'cards'} into ${meldLabel}`);
      return;
    }
  } else {
    stagedMelds.push({ rank, cards: chosen });
  }

  playTone(620, 0.08);
  saveGame();
  render();
}

function stagedPoints() {
  return stagedMelds.reduce((sum, m) => sum + m.cards.reduce((s, c) => s + cardPoints(c), 0), 0);
}

function commitStagedMelds() {
  const minPts = getMinMeld(state.round);
  if (stagedPoints() < minPts) {
    showBanner(`Need at least ${minPts} points to lock your initial meld.`, false);
    return;
  }
  state.teams.A.hasInitialMeld = true;
  stagedMelds.forEach(m => addCardsToTeamMeld('A', m.rank, m.cards));
  stagedMelds = [];
  checkFootPickup(state.players[0]);
  showBanner(`${teamName('A')} unlocked Initial Meld!`);
  playTone(740, 0.16);
  saveGame();
  render();
}

function cancelStagedMelds() {
  const p = state.players[0];
  stagedMelds.forEach(m => p.hand.push(...m.cards));
  stagedMelds = [];
  saveGame();
  render();
}

function humanDiscardSelected() {
  if (state.roundOver || state.currentPlayer !== 0 || state.phase !== 'play') return;
  if (stagedMelds.length > 0) {
    showBanner('Lock or cancel your staged initial meld before discarding.', false);
    return;
  }
  if (selectedIds.size !== 1) {
    showBanner('Select exactly 1 card to discard.', false);
    return;
  }
  const p = state.players[0];
  const id = [...selectedIds][0];
  const idx = p.hand.findIndex(c => c.id === id);
  if (idx === -1) return;

  if (p.inFoot && p.hand.length === 1) {
    if (!validateGoOutOrPenalize()) return;
  }

  const [card] = p.hand.splice(idx, 1);
  state.discard.push(card);
  selectedIds.clear();
  playTone(340, 0.07);

  if (p.inFoot && p.hand.length === 0) {
    endRound('A', p.name, `Discarded final card: ${formatCardShort(card)}`);
    return;
  }
  checkFootPickup(p);
  nextTurn();
}

function nextTurn() {
  if (state.stock.length === 0) {
    endRound(null);
    return;
  }
  clearNewlyDrawnGlow();
  state.partnerGoOutApproved = false;
  state.currentPlayer = (state.currentPlayer + 1) % state.numPlayers;
  state.phase = 'draw';
  saveGame();
  render();

  if (!state.players[state.currentPlayer].isHuman && !state.roundOver) {
    setTimeout(runAITurn, AI_TURN_DELAY_MS);
  }
}

function runAITurn() {
  if (state.roundOver) return;
  const p = state.players[state.currentPlayer];
  const team = state.teams[p.team];
  const isSharp = state.aiMode === 'sharp';
  const isHumanPartner = state.numPlayers === 4 && !p.isHuman && p.team === 'A';
  const drawCount = state.drawCount || 2;
  const minPts = getMinMeld(state.round);
  let tookDiscard = false;
  let finalMoveDesc = '';

  // Allow AI to empty its Hand completely to pick up the Foot; only reserve cards when in Foot and unable to go out
  const minReserveAfterMeld = () => (!p.inFoot ? 0 : (canGoOut(p.team) ? 0 : 2));

  // Sharp AI: Try to pick up the Discard Pile if holding 2 matching naturals
  if (isSharp && state.discard.length > 0) {
    const top = state.discard[state.discard.length - 1];
    if (top.rank !== '3' && !isWild(top)) {
      const naturals = p.hand.filter(c => c.rank === top.rank);
      if (naturals.length >= 2) {
        const setPts = cardPoints(top) * 3;
        if (team.hasInitialMeld || setPts >= minPts) {
          const takeCount = Math.min(7, state.discard.length);
          const taken = state.discard.splice(state.discard.length - takeCount, takeCount);
          const topCard = taken.pop();
          const matchIds = [naturals[0].id, naturals[1].id];
          const usedNaturals = [];
          p.hand = p.hand.filter(c => {
            if (matchIds.includes(c.id)) { usedNaturals.push(c); return false; }
            return true;
          });
          team.hasInitialMeld = true;
          addCardsToTeamMeld(p.team, top.rank, [...usedNaturals, topCard]);
          p.hand.push(...taken);
          tookDiscard = true;
          finalMoveDesc = `Melded into ${top.rank}s`;
          showBanner(`${p.name} picked up the Discard Pile with ${top.rank}s!`);
        }
      }
    }
  }

  // Standard Draw if Discard wasn't taken
  if (!tookDiscard) {
    for (let i = 0; i < drawCount && state.stock.length > 0; i++) {
      p.hand.push(state.stock.pop());
    }
  }

  const byRank = {};
  const wildsInHand = [];
  p.hand.forEach(c => {
    if (isWild(c)) {
      wildsInHand.push(c);
    } else if (c.rank !== '3') {
      if (!byRank[c.rank]) byRank[c.rank] = [];
      byRank[c.rank].push(c);
    }
  });

  if (!team.hasInitialMeld) {
    const candidates = Object.entries(byRank).filter(([, arr]) => arr.length >= 3);
    let totalPts = candidates.reduce((s, [, arr]) => s + arr.reduce((a, c) => a + cardPoints(c), 0), 0);

    // Sharp AI can also include a 2-natural + 1-wild set to hit initial meld
    let sharpWildSet = null;
    if (isSharp && totalPts < minPts && wildsInHand.length > 0) {
      const pair = Object.entries(byRank).find(([, arr]) => arr.length === 2);
      if (pair) {
        const w = wildsInHand[0];
        const pairPts = pair[1].reduce((a, c) => a + cardPoints(c), 0) + cardPoints(w);
        if (totalPts + pairPts >= minPts) {
          sharpWildSet = { rank: pair[0], cards: [...pair[1], w] };
          totalPts += pairPts;
        }
      }
    }

    if (totalPts >= minPts) {
      team.hasInitialMeld = true;
      candidates.forEach(([rank, arr]) => {
        const ids = new Set(arr.map(c => c.id));
        p.hand = p.hand.filter(c => !ids.has(c.id));
        addCardsToTeamMeld(p.team, rank, arr);
        finalMoveDesc = `Melded into ${rank}s`;
      });
      if (sharpWildSet) {
        const ids = new Set(sharpWildSet.cards.map(c => c.id));
        p.hand = p.hand.filter(c => !ids.has(c.id));
        addCardsToTeamMeld(p.team, sharpWildSet.rank, sharpWildSet.cards);
        finalMoveDesc = `Melded into ${sharpWildSet.rank}s`;
      }
      showBanner(`${p.name} unlocked ${teamName(p.team)}'s Initial Meld!`);
    }
  } else {
    // Play natural melds & additions
    for (const [rank, arr] of Object.entries(byRank)) {
      if (team.melds[rank] || arr.length >= 3) {
        const canFinish = p.inFoot && canGoOut(p.team);
        if (p.hand.length - arr.length >= minReserveAfterMeld() || canFinish) {
          const desc = `Melded final ${arr.length === 1 ? 'card' : 'cards'} into ${rank}s`;
          if (isHumanPartner && canFinish && p.hand.length - arr.length === 0) {
            promptPartnerGoOut({ type: 'meld', rank, cards: arr, finalMoveDesc: desc });
            return;
          }
          const ids = new Set(arr.map(c => c.id));
          p.hand = p.hand.filter(c => !ids.has(c.id));
          addCardsToTeamMeld(p.team, rank, arr);
          finalMoveDesc = desc;
        }
      }
    }

    // Meld Wilds into Wild Card Books (when enabled) or add wilds to push Dirty Books (Sharp AI)
    const curWilds = p.hand.filter(isWild);
    const canFinish = p.inFoot && canGoOut(p.team);
    if (state.wildBooksEnabled && (team.melds['WILD'] || curWilds.length >= 3)) {
      if (curWilds.length > 0 && (p.hand.length - curWilds.length >= minReserveAfterMeld() || canFinish)) {
        const desc = `Melded final ${curWilds.length === 1 ? 'card' : 'cards'} into Wilds`;
        if (isHumanPartner && canFinish && p.hand.length - curWilds.length === 0) {
          promptPartnerGoOut({ type: 'meld', rank: 'WILD', cards: curWilds, finalMoveDesc: desc });
          return;
        }
        const ids = new Set(curWilds.map(c => c.id));
        p.hand = p.hand.filter(c => !ids.has(c.id));
        addCardsToTeamMeld(p.team, 'WILD', curWilds);
        finalMoveDesc = desc;
      }
    } else if (isSharp && curWilds.length > 0) {
      const targetEntry = Object.entries(team.melds).find(([rk, cards]) => {
        if (rk === 'WILD' || cards.length >= 7) return false;
        const nats = cards.filter(c => !isWild(c)).length;
        const wlds = cards.filter(isWild).length;
        return nats > wlds + 1;
      });
      if (targetEntry && p.hand.length - 1 >= minReserveAfterMeld()) {
        const w = curWilds[0];
        p.hand = p.hand.filter(c => c.id !== w.id);
        addCardsToTeamMeld(p.team, targetEntry[0], [w]);
        finalMoveDesc = `Melded wild into ${targetEntry[0]}s`;
      }
    }
  }

  checkFootPickup(p);

  // Guard: Never discard the final Foot card if team cannot legally go out
  const blockedFromGoingOut = p.inFoot && p.hand.length === 1 && !canGoOut(p.team);
  if (p.hand.length > 0 && !blockedFromGoingOut) {
    let discardIdx = p.hand.findIndex(c => c.rank === '3');
    if (discardIdx === -1) {
      discardIdx = p.hand.findIndex(c => !isWild(c));
    }
    if (discardIdx === -1) discardIdx = 0;

    if (isHumanPartner && p.inFoot && p.hand.length === 1 && canGoOut(p.team)) {
      const finalCard = p.hand[discardIdx];
      promptPartnerGoOut({
        type: 'discard',
        card: finalCard,
        finalMoveDesc: `Discarded final card: ${formatCardShort(finalCard)}`
      });
      return;
    }

    const [disc] = p.hand.splice(discardIdx, 1);
    state.discard.push(disc);
    finalMoveDesc = `Discarded final card: ${formatCardShort(disc)}`;
  }

  if (p.inFoot && p.hand.length === 0 && canGoOut(p.team)) {
    endRound(p.team, p.name, finalMoveDesc || 'Played final Foot card');
    return;
  }
  checkFootPickup(p);

  // Passive early heads-up when Helen is in her Foot with 3 or fewer cards
  if (isHumanPartner && p.inFoot && p.hand.length > 0 && p.hand.length <= 3) {
    const cw = p.hand.length === 1 ? 'card' : 'cards';
    showBanner(`Helen: "Down to ${p.hand.length} ${cw} in my Foot — start dumping your points!"`);
  }

  nextTurn();
}

function endRound(goingOutTeam, winningPlayerName = null, finalMove = '') {
  state.roundOver = true;
  clearNewlyDrawnGlow();
  dismissFootAlert();
  closePartnerHandModal();
  const calcTeam = (teamKey) => {
    const books = countBooks(teamKey);
    const cleanPts = books.clean * 500;
    const dirtyPts = books.dirty * 300;
    const wildPts = books.wild * 1500;
    const goOutPts = goingOutTeam === teamKey ? 100 : 0;
    let meldedPts = 0;
    Object.values(state.teams[teamKey].melds).forEach(arr => {
      arr.forEach(c => { meldedPts += cardPoints(c); });
    });
    let penaltyPts = state.teams[teamKey].goOutPenalties || 0;
    state.players.filter(p => p.team === teamKey).forEach(p => {
      [...p.hand, ...p.foot].forEach(c => {
        const v = cardPoints(c);
        penaltyPts += (v < 0 ? Math.abs(v) : v);
      });
    });
    return {
      total: cleanPts + dirtyPts + wildPts + goOutPts + meldedPts - penaltyPts,
      cleanPts,
      dirtyPts,
      wildPts,
      books,
      goOutPts,
      meldedPts,
      penaltyPts
    };
  };

  const resA = calcTeam('A');
  const resB = calcTeam('B');
  state.scores.A += resA.total;
  state.scores.B += resB.total;
  state.roundHistory.push({
    round: state.round,
    A: resA.total,
    B: resB.total,
    detailA: resA,
    detailB: resB
  });

  if (state.goalType === 'points') {
    if (state.scores.A >= state.goalPoints || state.scores.B >= state.goalPoints) {
      state.matchOver = true;
    }
  } else {
    if (state.round >= (state.goalRounds || 4)) {
      state.matchOver = true;
    }
  }

  const nameA = teamName('A');
  const nameB = teamName('B');

  state.lastUpdate = goingOutTeam
    ? `Round ${state.round} ended — ${winningPlayerName || teamName(goingOutTeam)} went out (${finalMove})!`
    : `Round ${state.round} ended — Zero stockpile remaining.`;

  saveGame();
  render();

  const moveHtml = (goingOutTeam && winningPlayerName)
    ? `<div>Going Out Player: <strong>${escapeHtml(winningPlayerName)}</strong> (${escapeHtml(teamName(goingOutTeam))})</div><div>Final Move: <strong>${escapeHtml(finalMove)}</strong></div>`
    : '';

  if (!goingOutTeam) {
    if (state.matchOver) {
      const matchWinner = state.scores.A > state.scores.B ? 'A' : (state.scores.B > state.scores.A ? 'B' : null);
      const sub = matchWinner
        ? `Match Complete — WINNER: ${teamName(matchWinner).toUpperCase()} (${state.scores.A.toLocaleString()} to ${state.scores.B.toLocaleString()})`
        : `Match Complete — Tied at ${state.scores.A.toLocaleString()} points!`;
      showEndOverlay('ROUND ENDED - ZERO STOCKPILE REMAINING', sub, 'zero-stock');
    } else {
      showEndOverlay(
        'ROUND ENDED - ZERO STOCKPILE REMAINING',
        `Round ${state.round} complete — ${nameA}: ${resA.total} pts | ${nameB}: ${resB.total} pts`,
        'zero-stock'
      );
    }
  } else if (state.matchOver) {
    const matchWinner = state.scores.A > state.scores.B ? 'A' : (state.scores.B > state.scores.A ? 'B' : null);
    if (matchWinner) {
      showEndOverlay(
        `WINNER - ${teamName(matchWinner).toUpperCase()}`,
        `Match Complete! Final Score: ${nameA} ${state.scores.A.toLocaleString()} — ${nameB} ${state.scores.B.toLocaleString()}`,
        matchWinner === 'A' ? 'winner-a' : 'winner-b',
        moveHtml
      );
    } else {
      showEndOverlay(
        'MATCH TIED!',
        `Match Complete! Both teams finished with ${state.scores.A.toLocaleString()} points.`,
        '',
        moveHtml
      );
    }
  } else {
    showEndOverlay(
      `WINNER - ${teamName(goingOutTeam).toUpperCase()}`,
      `Round ${state.round} Complete — ${nameA}: ${resA.total} pts | ${nameB}: ${resB.total} pts`,
      goingOutTeam === 'A' ? 'winner-a' : 'winner-b',
      moveHtml
    );
  }
}

function advanceRound() {
  closeScoreModal();
  if (!state.matchOver) {
    state.round++;
    dealRound();
  } else {
    openSetupModal();
  }
}

function toggleSortMode() {
  sortMode = sortMode === 'rank' ? 'group' : 'rank';
  document.getElementById('btnSort').textContent = sortMode === 'rank' ? 'Sort: Rank' : 'Sort: Group Melds';
  render();
}

function clearSelection() {
  selectedIds.clear();
  render();
}

function getSortedHand(hand) {
  const copy = [...hand];
  const rankOrder = (r) => RANKS.indexOf(r);
  if (sortMode === 'rank') {
    return copy.sort((a, b) => rankOrder(a.rank) - rankOrder(b.rank));
  }
  const counts = {};
  copy.forEach(c => { counts[c.rank] = (counts[c.rank] || 0) + 1; });
  return copy.sort((a, b) => {
    const aScore = isWild(a) ? 50 : (counts[a.rank] >= 3 ? 100 + counts[a.rank] : counts[a.rank]);
    const bScore = isWild(b) ? 50 : (counts[b.rank] >= 3 ? 100 + counts[b.rank] : counts[b.rank]);
    if (bScore !== aScore) return bScore - aScore;
    return rankOrder(a.rank) - rankOrder(b.rank);
  });
}

function createCardEl(card, clickable = false) {
  const div = document.createElement('div');
  const classes = ['card'];
  if (isRed(card)) classes.push('red');
  if (isWild(card)) classes.push('wild');
  if (card.rank === '3' && isRed(card)) classes.push('penalty-red3');
  if (clickable && newlyDrawnIds.has(card.id)) classes.push('newly-drawn');
  if (selectedIds.has(card.id)) classes.push('selected');
  div.className = classes.join(' ');

  const meldsA = state && state.teams && state.teams.A ? state.teams.A.melds : {};
  const isPlayableMatch = clickable && state && state.teams && state.teams.A && state.teams.A.hasInitialMeld && (
    (!isWild(card) && card.rank !== '3' && Boolean(meldsA[card.rank])) ||
    (isWild(card) && state.wildBooksEnabled && Boolean(meldsA['WILD']))
  );

  const label = card.rank === 'JOKER' ? 'JKR' : card.rank;
  const pts = cardPoints(card);
  div.innerHTML = `
    <div class="card-corner"><span>${label}</span><span>${card.suit}</span></div>
    ${isPlayableMatch ? '<span class="meld-match-dot" title="Matches your team\'s meld on the table"></span>' : ''}
    <div class="card-center">${card.suit}</div>
    <div class="card-pts">${pts > 0 ? '+' + pts : pts}</div>
    <div class="card-corner bottom"><span>${label}</span><span>${card.suit}</span></div>
  `;

  if (clickable) {
    div.title = 'Click to select • Double-click to select all of this rank';
    div.onclick = () => {
      const now = Date.now();
      if (lastClickedCardId === card.id && (now - lastClickTime) < 360) {
        const matches = state.players[0].hand.filter(c => c.rank === card.rank);
        matches.forEach(c => selectedIds.add(c.id));
        lastClickedCardId = null;
        lastClickTime = 0;
        playTone(640, 0.06, 'sine', 0.07);
      } else {
        if (selectedIds.has(card.id)) selectedIds.delete(card.id);
        else selectedIds.add(card.id);
        lastClickedCardId = card.id;
        lastClickTime = now;
        playTone(460, 0.04, 'sine', 0.05);
      }
      render();
    };
  }
  return div;
}

function renderMelds(containerId, teamKey) {
  const box = document.getElementById(containerId);
  box.innerHTML = '';
  const melds = state.teams[teamKey].melds;
  const entries = Object.entries(melds).sort(([a], [b]) => {
    const order = (r) => (r === 'WILD' ? 99 : RANKS.indexOf(r));
    return order(a) - order(b);
  });
  if (entries.length === 0) {
    box.innerHTML = '<span style="font-size:0.75rem; color:var(--text-muted);">No melds on table yet.</span>';
    return;
  }
  entries.forEach(([rank, cards]) => {
    const isBook = cards.length >= 7;
    const isWildPile = rank === 'WILD';
    const hasWild = cards.some(isWild);
    const pile = document.createElement('div');
    pile.className = 'meld-pile' +
      (isBook ? (isWildPile ? ' book-wild' : (hasWild ? ' book-dirty' : ' book-clean')) : '') +
      (state.lastLockedKey === `${teamKey}_${rank}` ? ' just-locked' : '');

    const badge = isBook
      ? (isWildPile
          ? '<span class="badge-wild">WILD +1500</span>'
          : (hasWild ? '<span class="badge-dirty">DIRTY +300</span>' : '<span class="badge-clean">CLEAN +500</span>'))
      : `<span class="meld-count">${cards.length}/7</span>`;

    const labelHtml = isWildPile
      ? `<span class="meld-rank-label" style="color:var(--wild-glow);">Wilds</span>`
      : `<span class="meld-rank-label">${rank}<span class="meld-rank-suffix">s</span></span>`;

    pile.innerHTML = `
      <div class="meld-top">
        ${labelHtml}
        ${badge}
      </div>
      <div class="meld-sub">
        <span>Naturals: ${cards.filter(c => !isWild(c)).length}</span>
        <span>Wilds: ${cards.filter(isWild).length}</span>
      </div>
    `;
    box.appendChild(pile);
  });
}

function buildTeamColumn(teamKey, playersWithIdx) {
  const col = document.createElement('div');
  col.className = 'team-column';
  const isA = teamKey === 'A';
  const isSingle = playersWithIdx.length === 1;
  const score = isA ? state.scores.A : state.scores.B;

  const header = document.createElement('div');
  header.className = `team-header-box ${isA ? 'team-a' : 'team-b'}`;
  header.innerHTML = `
    <span>${escapeHtml(teamName(teamKey))}</span>
    <span class="team-header-score">${score.toLocaleString()} PTS</span>
  `;
  col.appendChild(header);

  const bracket = document.createElement('div');
  bracket.className = `team-bracket ${isA ? 'bracket-a' : 'bracket-b'}${isSingle ? ' single-player' : ''}`;
  col.appendChild(bracket);

  const grid = document.createElement('div');
  grid.className = `team-players-grid${isSingle ? ' single-player' : ''}`;

  playersWithIdx.forEach(({ p, idx }) => {
    const ringClass = isA ? 'ring-team-a' : 'ring-team-b';
    const isHumanPartner = state.numPlayers === 4 && !p.isHuman && p.team === 'A';
    const isPartnerClosing = isHumanPartner && p.inFoot && p.hand.length > 0 && p.hand.length <= 3 && !state.roundOver;
    const div = document.createElement('div');
    div.className = 'seat-card' +
      (idx === state.currentPlayer && !state.roundOver ? ' active-turn' : '') +
      (isHumanPartner ? ' clickable-partner' : '');

    if (isHumanPartner) {
      div.title = "Click to view Helen's current hand";
      div.onclick = openPartnerHandModal;
    }

    div.innerHTML = `
      <div class="avatar-ring ${ringClass}">
        <img src="${p.avatar}" alt="${p.name}" onerror="this.style.display='none'; this.parentElement.textContent='${p.initials}';" />
      </div>
      <div class="seat-info">
        <div class="seat-name">${p.name}</div>
        <div class="seat-meta">
          <span>${p.inFoot ? 'Foot' : 'Hand'}: <strong>${p.hand.length}</strong></span>
          <span class="${p.inFoot ? 'foot-badge' : ''}">${p.inFoot ? 'IN FOOT' : `Foot: <strong>${p.foot.length}</strong>`}</span>
          ${isPartnerClosing ? '<span class="closing-badge">CLOSING</span>' : ''}
        </div>
      </div>
    `;
    grid.appendChild(div);
  });

  col.appendChild(grid);
  return col;
}

function render() {
  if (!state) return;
  const minMeld = getMinMeld(state.round);
  const drawCount = state.drawCount || 2;
  const drawWord = drawCount === 1 ? 'card' : 'cards';

  // Top HUD Round / Goal display
  if (state.goalType === 'points') {
    document.getElementById('hudGoalChip').innerHTML = `Round <strong>${state.round}</strong> &bull; Goal <strong>${state.goalPoints.toLocaleString()}</strong>`;
  } else {
    document.getElementById('hudGoalChip').innerHTML = `Round <strong>${state.round} / ${state.goalRounds || 4}</strong>`;
  }

  document.getElementById('hudMinMeld').textContent = `${minMeld} pts`;
  document.getElementById('stockCount').textContent = state.stock.length;
  document.getElementById('discardCount').textContent = state.discard.length;
  document.getElementById('stockDrawLabel').textContent = `DRAW ${drawCount}`;
  document.getElementById('btnDraw2').textContent = `Draw ${drawCount}`;

  // Dynamic Team Names on Meld Boards
  document.getElementById('teamATitle').textContent = `Your Team Melds (${teamName('A')})`;
  document.getElementById('teamBTitle').textContent = `Opponents Melds (${teamName('B')})`;

  if (state.lastUpdate) {
    document.getElementById('lastUpdateText').textContent = state.lastUpdate;
  }

  // Render Team A (left) and Team B (right) columns with down-brackets
  const seatsRow = document.getElementById('seatsRow');
  seatsRow.innerHTML = '';
  const teamAPlayers = [];
  const teamBPlayers = [];
  state.players.forEach((p, idx) => {
    if (p.team === 'A') teamAPlayers.push({ p, idx });
    else teamBPlayers.push({ p, idx });
  });
  seatsRow.appendChild(buildTeamColumn('A', teamAPlayers));
  seatsRow.appendChild(buildTeamColumn('B', teamBPlayers));

  const isMyDraw = !state.roundOver && state.currentPlayer === 0 && state.phase === 'draw';
  const isMyPlay = !state.roundOver && state.currentPlayer === 0 && state.phase === 'play';

  // Check if human player can pick up the Discard Pile right now
  let canPickupDiscard = false;
  if (isMyDraw && state.discard.length > 0) {
    const topDisc = state.discard[state.discard.length - 1];
    if (topDisc.rank !== '3' && !isWild(topDisc)) {
      const natMatches = state.players[0].hand.filter(c => c.rank === topDisc.rank).length;
      canPickupDiscard = natMatches >= 2;
    }
  }

  const discSlot = document.getElementById('discardTopSlot');
  discSlot.innerHTML = '';
  discSlot.classList.toggle('pickup-ready', canPickupDiscard);
  if (state.discard.length > 0) {
    discSlot.appendChild(createCardEl(state.discard[state.discard.length - 1], false));
  } else {
    discSlot.innerHTML = '<div class="card-back" style="opacity:0.4;">EMPTY</div>';
  }

  const activeP = state.players[state.currentPlayer];
  const turnHtml = state.roundOver
    ? 'Round Complete — Check <span class="action-red">Scorecard</span>.'
    : (activeP.isHuman
        ? (state.phase === 'draw'
            ? `Your Turn — <span class="action-red">Draw ${drawCount}</span> ${drawWord} or <span class="action-red">Pickup</span> the Discard Pile.`
            : 'Your Turn — <span class="action-red">Meld</span> sets or <span class="action-red">Discard 1</span> card.')
        : `${activeP.name} is thinking...`);

  const phaseLabel = state.roundOver ? 'ROUND OVER' : (state.phase === 'draw' ? 'DRAW PHASE' : 'PLAY PHASE');

  document.getElementById('turnStatus').innerHTML = turnHtml;
  document.getElementById('phasePill').textContent = phaseLabel;

  const stPts = stagedPoints();
  const teamA = state.teams.A;
  const meter = document.getElementById('stagingMeter');
  if (teamA.hasInitialMeld) {
    meter.innerHTML = 'Initial Meld: <span class="ok">UNLOCKED ✓</span>';
  } else {
    meter.innerHTML = `Initial Meld Staging: <span class="${stPts >= minMeld ? 'ok' : 'need'}">${stPts} / ${minMeld} pts</span>`;
  }

  const booksA = countBooks('A');
  const req = requiredBooks();
  let bookHtml = `
    <span class="badge-clean">Clean Books: ${booksA.clean} / ${req.clean}</span>
    <span class="badge-dirty">Dirty Books: ${booksA.dirty} / ${req.dirty}</span>
  `;
  if (state.wildBooksEnabled) {
    bookHtml += `<span class="badge-wild">Wild Books: ${booksA.wild}</span>`;
  }
  document.getElementById('bookProgress').innerHTML = bookHtml;

  document.getElementById('teamAMeldStatus').textContent = teamA.hasInitialMeld ? 'Initial Meld Complete' : `Needs ${minMeld} pts`;
  document.getElementById('teamBMeldStatus').textContent = state.teams.B.hasInitialMeld ? 'Initial Meld Complete' : `Needs ${minMeld} pts`;

  renderMelds('meldsA', 'A');
  renderMelds('meldsB', 'B');
  state.lastLockedKey = null;

  document.getElementById('btnCommitStage').style.display = (!teamA.hasInitialMeld && stagedMelds.length > 0) ? 'inline-block' : 'none';
  document.getElementById('btnCancelStage').style.display = (!teamA.hasInitialMeld && stagedMelds.length > 0) ? 'inline-block' : 'none';

  const p0 = state.players[0];
  const handBox = document.getElementById('humanHand');
  handBox.innerHTML = '';
  const sorted = getSortedHand(p0.hand);
  sorted.forEach(c => handBox.appendChild(createCardEl(c, true)));

  // Live Hand Penalty Risk Counter
  let handPenPts = 0;
  p0.hand.forEach(c => {
    const v = cardPoints(c);
    handPenPts += (v < 0 ? Math.abs(v) : v);
  });
  const zoneName = p0.inFoot ? 'Foot' : 'Hand';
  const cardWord = p0.hand.length === 1 ? 'card' : 'cards';
  document.getElementById('handRiskChip').innerHTML =
    `${zoneName}: <strong>${p0.hand.length} ${cardWord}</strong> &bull; <span class="risk-pts">-${handPenPts} pts</span>`;

  // Live Selected Points Counter on Meld Selected button
  const btnMeld = document.getElementById('btnMeld');
  const selCards = p0.hand.filter(c => selectedIds.has(c.id));
  if (selCards.length > 0) {
    const selPts = selCards.reduce((sum, c) => sum + cardPoints(c), 0);
    const sign = selPts > 0 ? '+' : '';
    btnMeld.textContent = `Meld Selected (${sign}${selPts} pts)`;
  } else {
    btnMeld.textContent = 'Meld Selected';
  }

  btnMeld.disabled = !isMyPlay;
  document.getElementById('btnDiscard').disabled = !isMyPlay;
  document.getElementById('btnDraw2').disabled = !isMyDraw;

  const btnPickup = document.getElementById('btnPickup');
  btnPickup.disabled = !isMyDraw || state.discard.length === 0;
  btnPickup.classList.toggle('pickup-ready', canPickupDiscard);
  btnPickup.textContent = canPickupDiscard ? 'Pickup ★' : 'Pickup';

  const goOutBtn = document.getElementById('btnGoOut');
  const goOutSep = document.getElementById('goOutSep');
  if (state.numPlayers === 4) {
    goOutBtn.style.display = 'inline-block';
    goOutSep.style.display = 'inline-block';
    goOutBtn.disabled = !isMyPlay || !p0.inFoot;
    if (state.partnerGoOutApproved) {
      goOutBtn.textContent = 'GO OUT: OK ✓';
      goOutBtn.classList.add('approved');
    } else {
      goOutBtn.textContent = 'GO OUT?';
      goOutBtn.classList.remove('approved');
    }
  } else {
    goOutBtn.style.display = 'none';
    goOutSep.style.display = 'none';
  }
}

function openRulesModal() { document.getElementById('rulesModal').classList.add('open'); }
function closeRulesModal() { document.getElementById('rulesModal').classList.remove('open'); }
function openSetupModal() {
  if (state) {
    document.getElementById('optTeamAName').value = (state.teamNames && state.teamNames.A !== 'Team A') ? state.teamNames.A : '';
    document.getElementById('optTeamBName').value = (state.teamNames && state.teamNames.B !== 'Team B') ? state.teamNames.B : '';
    document.getElementById('optPlayers').value = String(state.numPlayers || 4);
    document.getElementById('optStackSize').value = String(state.stackSize || 13);
    document.getElementById('optDecks').value = String(state.numDecks || 5);
    document.getElementById('optDrawCount').value = String(state.drawCount || 2);
    document.getElementById('optGoalType').value = state.goalType || 'rounds';
    document.getElementById('optGoalRounds').value = String(state.goalRounds || 4);
    setupGoalPoints = state.goalPoints || 10000;
    document.getElementById('optGoalPointsLabel').textContent = setupGoalPoints.toLocaleString();
    document.getElementById('optWildBooks').value = state.wildBooksEnabled ? 'true' : 'false';
    document.getElementById('optReducedDirty').value = (!state.wildBooksEnabled || state.reducedDirtyWithWild) ? 'true' : 'false';
    document.getElementById('optAiMode').value = state.aiMode || 'casual';
    toggleGoalInputs();
    toggleWildInputs();
  }
  document.getElementById('setupModal').classList.add('open');
}
function closeSetupModal() { document.getElementById('setupModal').classList.remove('open'); }
function closeScoreModal() { document.getElementById('scoreModal').classList.remove('open'); }

function handleBackdropClose(e, id) {
  if (e.target.id === id) {
    document.getElementById(id).classList.remove('open');
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeRulesModal();
    closeSetupModal();
    closeScoreModal();
    closeSavesModal();
    closePartnerHandModal();
    dismissFootAlert();
  }
});

function buildBreakdownHtml(d) {
  if (!d) return '<span style="color:var(--text-muted);">—</span>';
  const cleanVal = d.cleanPts !== undefined ? d.cleanPts : (d.books ? d.books.clean * 500 : 0);
  const dirtyVal = d.dirtyPts !== undefined ? d.dirtyPts : (d.books ? d.books.dirty * 300 : 0);
  const wildVal = d.wildPts || 0;
  const goOutVal = d.goOutPts || 0;
  const meldVal = d.meldedPts || 0;
  const penVal = d.penaltyPts || 0;

  const wildRow = (state.wildBooksEnabled || wildVal > 0)
    ? `<div class="bd-line bd-wild"><span class="bd-label">WILD BOOKS</span><span class="bd-val">+${wildVal}</span></div>`
    : '';

  return `
    <div class="breakdown-list">
      <div class="bd-line bd-clean"><span class="bd-label">CLEAN BOOKS</span><span class="bd-val">+${cleanVal}</span></div>
      <div class="bd-line bd-dirty"><span class="bd-label">DIRTY BOOKS</span><span class="bd-val">+${dirtyVal}</span></div>
      ${wildRow}
      <div class="bd-line bd-meld"><span class="bd-label">MELDED CARDS</span><span class="bd-val">+${meldVal}</span></div>
      <div class="bd-line bd-purple"><span class="bd-label">GOING OUT FIRST</span><span class="bd-val">${goOutVal > 0 ? '+' + goOutVal : '0'}</span></div>
      <div class="bd-line bd-penalty"><span class="bd-label">PENALTIES</span><span class="bd-val">${penVal > 0 ? '-' + penVal : '0'}</span></div>
    </div>
  `;
}

function openScoreModal() {
  document.getElementById('scoreHeadA').textContent = teamName('A');
  document.getElementById('scoreHeadB').textContent = teamName('B');

  const tbody = document.getElementById('scoreTableBody');
  tbody.innerHTML = '';

  if (state.roundHistory.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:14px;">No completed rounds yet.</td></tr>';
  } else {
    state.roundHistory.forEach(r => {
      tbody.innerHTML += `
        <tr class="score-round-row">
          <td>Round ${r.round}</td>
          <td style="color:var(--team-a);">${r.A > 0 ? '+' + r.A : r.A} pts</td>
          <td style="color:var(--team-b);">${r.B > 0 ? '+' + r.B : r.B} pts</td>
        </tr>
        <tr class="score-detail-row">
          <td style="color:var(--text-muted); font-size:0.68rem;">Breakdown</td>
          <td>${buildBreakdownHtml(r.detailA)}</td>
          <td>${buildBreakdownHtml(r.detailB)}</td>
        </tr>
      `;
    });
  }

  tbody.innerHTML += `
    <tr>
      <th>TOTAL</th>
      <th style="color:var(--team-a); font-size:0.95rem;">${state.scores.A.toLocaleString()} pts</th>
      <th style="color:var(--team-b); font-size:0.95rem;">${state.scores.B.toLocaleString()} pts</th>
    </tr>
  `;

  const nextBtn = document.getElementById('btnNextRound');
  nextBtn.style.display = state.roundOver ? 'inline-block' : 'none';
  nextBtn.textContent = state.matchOver ? 'Start New Match' : `Deal Round ${state.round + 1}`;
  document.getElementById('scoreModal').classList.add('open');
}

syncAudioButton();
initFirebase();

if (loadGame()) {
  render();
  if (!state.players[state.currentPlayer].isHuman && !state.roundOver) {
    setTimeout(runAITurn, AI_TURN_DELAY_MS);
  }
} else {
  state = {
    saveId: newSaveId(),
    startedAt: new Date().toISOString(),
    teamNames: { A: 'Team A', B: 'Team B' },
    numPlayers: 4,
    stackSize: 13,
    numDecks: 5,
    drawCount: 2,
    goalType: 'rounds',
    goalRounds: 4,
    goalPoints: 10000,
    wildBooksEnabled: false,
    reducedDirtyWithWild: false,
    aiMode: 'casual',
    round: 1,
    scores: { A: 0, B: 0 },
    roundHistory: [],
    roundOver: false,
    matchOver: false
  };
  dealRound();
}
