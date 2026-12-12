import { recognize } from './recognizer.js';
import { GRADES } from './units.js';
import {
  dbGetAll,
  dbGet,
  dbPut,
  dbDelete,
  uid,
  logicalDateKey,
  addDaysToKey,
  requestPersistence,
  exportBackup,
  validateBackup,
  importBackup
} from './db.js';
import { renderFigure, canSpeak, speak } from './figure.js';

const PROFILE_COLORS = [
  '#3b82f6',
  '#ef4444',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899'
];
const MAX_PROFILES = 6;
const PAD_HEIGHT = 170;
const STROKE_WIDTH = 6;

const appEl = document.getElementById('app');

const state = {
  screen: 'loading', // 'onboarding' | 'home' | 'drill' | 'done'
  profiles: [],
  meta: null,
  currentProfile: null,
  activeGradeId: 'e1',
  history: [],
  reviews: [],
  modal: null,
  drill: null,
  done: null
};

let autoAdvanceTimer = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clearAutoAdvance() {
  if (autoAdvanceTimer !== null) {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatDate(iso) {
  if (!iso) return 'まだ';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

function localDateFilenameKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function gradeLabel(gradeId) {
  return GRADES.find((g) => g.id === gradeId)?.label || '小1';
}

function cloneQuestion(q) {
  return JSON.parse(JSON.stringify(q));
}

function isLowerElementary(unitId) {
  return typeof unitId === 'string' && (unitId.startsWith('e1-') || unitId.startsWith('e2-'));
}

function isValidNumberInput(str) {
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(str);
}

function isAnswerCorrect(userStr, expected) {
  const trimmed = String(userStr ?? '').trim();
  if (!isValidNumberInput(trimmed)) return false;
  const userNum = Number(trimmed);
  const expectedNum = Number(String(expected ?? '').trim());
  if (!Number.isFinite(userNum) || !Number.isFinite(expectedNum)) {
    return trimmed === String(expected ?? '').trim();
  }
  return userNum === expectedNum;
}

async function loadData() {
  const [profiles, meta, history, reviews] = await Promise.all([
    dbGetAll('profiles'),
    dbGet('meta', 'settings'),
    dbGetAll('history'),
    dbGetAll('review')
  ]);
  state.profiles = profiles || [];
  state.meta = meta || { key: 'settings', currentProfileId: null, lastExportAt: null, updatedAt: new Date().toISOString() };
  state.history = history || [];
  state.reviews = reviews || [];

  if (state.profiles.length === 0) {
    state.currentProfile = null;
    state.screen = 'onboarding';
    return;
  }

  let current = state.profiles.find((p) => p.id === state.meta.currentProfileId);
  if (!current) {
    current = state.profiles[0];
    state.meta.currentProfileId = current.id;
    state.meta.updatedAt = new Date().toISOString();
    await dbPut('meta', state.meta);
  }
  state.currentProfile = current;
  if (!GRADES.some((g) => g.id === state.activeGradeId) || state.screen === 'loading') {
    state.activeGradeId = current.gradeId || 'e1';
  }
  if (state.screen === 'loading' || state.screen === 'onboarding') {
    state.screen = 'home';
  }
}

async function saveMeta(patch) {
  const next = {
    key: 'settings',
    currentProfileId: state.meta?.currentProfileId || null,
    lastExportAt: state.meta?.lastExportAt || null,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  await dbPut('meta', next);
  state.meta = next;
}

async function createProfile({ name, color, gradeId }) {
  const now = new Date().toISOString();
  const profile = {
    id: uid(),
    name: name.trim(),
    color,
    gradeId,
    createdAt: now,
    updatedAt: now
  };
  await dbPut('profiles', profile);
  await saveMeta({ currentProfileId: profile.id });
  state.activeGradeId = profile.gradeId;
  await loadData();
}

async function switchProfile(profileId) {
  const target = state.profiles.find((p) => p.id === profileId);
  if (!target) return;
  await saveMeta({ currentProfileId: target.id });
  state.currentProfile = target;
  state.activeGradeId = target.gradeId || 'e1';
}

async function deleteProfile(profileId) {
  await dbDelete('profiles', profileId);
  const targetHistory = state.history.filter((h) => h.profileId === profileId);
  const targetReviews = state.reviews.filter((r) => r.profileId === profileId);
  await Promise.all([
    ...targetHistory.map((h) => dbDelete('history', h.key)),
    ...targetReviews.map((r) => dbDelete('review', r.key))
  ]);

  const remaining = state.profiles.filter((p) => p.id !== profileId);
  if (remaining.length === 0) {
    await saveMeta({ currentProfileId: null });
    state.screen = 'onboarding';
  } else if (state.meta?.currentProfileId === profileId) {
    await saveMeta({ currentProfileId: remaining[0].id });
    state.activeGradeId = remaining[0].gradeId || 'e1';
  }
  await loadData();
}

function selectQuestionsForDrill(allQuestions, historyList) {
  const histMap = new Map();
  for (const h of historyList) {
    histMap.set(h.questionId, h);
  }

  function pickFromLevel(level, count) {
    const pool = allQuestions.filter((q) => q.level === level);
    const unanswered = [];
    const wrongNotEver = [];
    const everCorrect = [];

    for (const q of pool) {
      const h = histMap.get(q.id);
      if (!h || !h.attempts) {
        unanswered.push(q);
      } else if (!h.everCorrect) {
        wrongNotEver.push(q);
      } else {
        everCorrect.push({ q, lastAnsweredAt: h.lastAnsweredAt || '' });
      }
    }

    const tier1 = shuffle(unanswered);
    const tier2 = shuffle(wrongNotEver);

    // Group everCorrect by lastAnsweredAt to shuffle within same timestamp
    const byTime = new Map();
    for (const item of everCorrect) {
      const k = item.lastAnsweredAt;
      if (!byTime.has(k)) byTime.set(k, []);
      byTime.get(k).push(item.q);
    }
    const sortedKeys = [...byTime.keys()].sort();
    const tier3 = sortedKeys.flatMap((k) => shuffle(byTime.get(k)));

    return [...tier1, ...tier2, ...tier3].slice(0, count);
  }

  const basic = pickFromLevel('basic', 6);
  const applied = pickFromLevel('applied', 3);
  const word = pickFromLevel('word', 1);
  let selected = [...basic, ...applied, ...word];

  if (selected.length < 10) {
    const usedIds = new Set(selected.map((q) => q.id));
    const remaining = shuffle(allQuestions.filter((q) => !usedIds.has(q.id)));
    selected = [...selected, ...remaining.slice(0, 10 - selected.length)];
  }
  return selected;
}

async function startUnitDrill(unit) {
  clearAutoAdvance();
  const res = await fetch(`data/${unit.id}.json`);
  if (!res.ok) {
    alert('問題データの読み込みに失敗しました。');
    return;
  }
  const allQuestions = await res.json();
  const profileHistory = state.history.filter((h) => h.profileId === state.currentProfile.id);
  const questions = selectQuestionsForDrill(allQuestions, profileHistory);
  if (questions.length === 0) {
    alert('問題が見つかりませんでした。');
    return;
  }

  state.drill = {
    mode: 'normal',
    title: unit.name,
    unitId: unit.id,
    questions,
    index: 0,
    results: [],
    strokes: [],
    recognizedChars: [],
    selectedCharIdx: null,
    feedback: null
  };
  state.screen = 'drill';
  render();
}

function startScheduledReview() {
  clearAutoAdvance();
  const today = logicalDateKey();
  const due = state.reviews
    .filter((r) => r.profileId === state.currentProfile.id && r.dueDate <= today && r.question)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0))
    .slice(0, 10);

  if (due.length === 0) return;

  state.drill = {
    mode: 'scheduled-review',
    title: '今日の復習',
    unitId: null,
    questions: due.map((r) => cloneQuestion(r.question)),
    index: 0,
    results: [],
    strokes: [],
    recognizedChars: [],
    selectedCharIdx: null,
    feedback: null
  };
  state.screen = 'drill';
  render();
}

function startWrongReview(wrongQuestions) {
  clearAutoAdvance();
  if (!wrongQuestions || wrongQuestions.length === 0) return;
  state.drill = {
    mode: 'wrong-review',
    title: 'まちがいの復習',
    unitId: null,
    questions: wrongQuestions.map((q) => cloneQuestion(q)),
    index: 0,
    results: [],
    strokes: [],
    recognizedChars: [],
    selectedCharIdx: null,
    feedback: null
  };
  state.screen = 'drill';
  render();
}

async function recordAnswer(q, isCorrect) {
  const profileId = state.currentProfile.id;
  const now = new Date().toISOString();
  const key = `${profileId}|${q.id}`;
  const unitId = q.unit || state.drill.unitId || 'e1-01';

  const existingHistory = await dbGet('history', key);
  const nextHistory = {
    key,
    profileId,
    questionId: q.id,
    unitId,
    attempts: (existingHistory?.attempts || 0) + 1,
    correctCount: (existingHistory?.correctCount || 0) + (isCorrect ? 1 : 0),
    everCorrect: Boolean(existingHistory?.everCorrect || isCorrect),
    lastCorrect: isCorrect,
    lastAnsweredAt: now,
    updatedAt: now
  };
  await dbPut('history', nextHistory);

  const today = logicalDateKey();
  const tomorrow = addDaysToKey(today, 1);
  const existingReview = await dbGet('review', key);

  if (state.drill.mode === 'normal') {
    if (!isCorrect) {
      await dbPut('review', {
        key,
        profileId,
        questionId: q.id,
        unitId,
        question: cloneQuestion(q),
        stage: 0,
        dueDate: tomorrow,
        wrongCount: (existingReview?.wrongCount || 0) + 1,
        updatedAt: now
      });
    }
  } else if (state.drill.mode === 'scheduled-review') {
    if (isCorrect) {
      const stage = existingReview?.stage ?? 0;
      if (stage === 0) {
        await dbPut('review', {
          ...existingReview,
          key,
          profileId,
          questionId: q.id,
          unitId,
          question: existingReview?.question || cloneQuestion(q),
          stage: 1,
          dueDate: addDaysToKey(today, 3),
          updatedAt: now
        });
      } else if (stage === 1) {
        await dbPut('review', {
          ...existingReview,
          key,
          profileId,
          questionId: q.id,
          unitId,
          question: existingReview?.question || cloneQuestion(q),
          stage: 2,
          dueDate: addDaysToKey(today, 7),
          updatedAt: now
        });
      } else {
        await dbDelete('review', key);
      }
    } else {
      await dbPut('review', {
        key,
        profileId,
        questionId: q.id,
        unitId,
        question: cloneQuestion(q),
        stage: 0,
        dueDate: tomorrow,
        wrongCount: (existingReview?.wrongCount || 0) + 1,
        updatedAt: now
      });
    }
  } else if (state.drill.mode === 'wrong-review') {
    if (!isCorrect) {
      await dbPut('review', {
        key,
        profileId,
        questionId: q.id,
        unitId,
        question: cloneQuestion(q),
        stage: 0,
        dueDate: tomorrow,
        wrongCount: (existingReview?.wrongCount || 0) + 1,
        updatedAt: now
      });
    }
  }
}

function advanceDrill() {
  clearAutoAdvance();
  if (!state.drill) return;
  if (state.drill.index + 1 >= state.drill.questions.length) {
    state.done = {
      title: state.drill.title,
      mode: state.drill.mode,
      items: state.drill.results.map((r) => ({
        ...r,
        expanded: !r.isCorrect
      }))
    };
    state.drill = null;
    state.screen = 'done';
    loadData().then(render);
    return;
  }

  state.drill.index += 1;
  state.drill.strokes = [];
  state.drill.recognizedChars = [];
  state.drill.selectedCharIdx = null;
  state.drill.feedback = null;
  render();
}

async function handleSubmitAnswer() {
  if (!state.drill || state.drill.feedback) return;
  const userStr = state.drill.recognizedChars.map((c) => c.char).join('');
  if (!userStr) return;

  const q = state.drill.questions[state.drill.index];
  const isCorrect = isAnswerCorrect(userStr, q.answer);

  state.drill.selectedCharIdx = null;
  state.drill.feedback = {
    isCorrect,
    userAnswer: userStr
  };
  state.drill.results.push({
    question: q,
    userAnswer: userStr,
    isCorrect
  });

  await recordAnswer(q, isCorrect);
  render();

  if (isCorrect) {
    clearAutoAdvance();
    autoAdvanceTimer = setTimeout(() => {
      advanceDrill();
    }, 900);
  }
}

async function handleExportBackup() {
  try {
    const data = await exportBackup();
    const json = JSON.stringify(data, null, 2);
    const filename = `sheltie-backup-${localDateFilenameKey()}.json`;
    const blob = new Blob([json], { type: 'application/json' });
    const file = new File([blob], filename, { type: 'application/json' });

    let shared = false;
    if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'sheltie バックアップ' });
        shared = true;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return;
        }
      }
    }

    if (!shared) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    await saveMeta({ lastExportAt: new Date().toISOString() });
    render();
  } catch (err) {
    alert(`書き出しに失敗しました: ${err?.message || err}`);
  }
}

function openImportFilePicker() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      const summary = validateBackup(obj);
      state.modal = {
        type: 'import',
        obj,
        summary,
        error: null,
        replaceConsent: false
      };
    } catch (err) {
      state.modal = {
        type: 'import',
        obj: null,
        summary: null,
        error: err?.message || 'バックアップファイルを読み込めませんでした。',
        replaceConsent: false
      };
    }
    render();
  });
  input.click();
}

function renderHeader(showProfileChip) {
  const p = state.currentProfile;
  return `
    <header class="app-header">
      <div>
        <div class="app-title">sheltie</div>
        <div class="app-subtitle">算数・数学ドリル</div>
      </div>
      ${
        showProfileChip && p
          ? `<button type="button" class="profile-chip" id="openProfileModal">
               <span class="profile-dot" style="background:${esc(p.color)}"></span>
               <span>${esc(p.name)}</span>
             </button>`
          : ''
      }
    </header>
  `;
}

function renderOnboarding() {
  const selectedColor = state.onboardingColor || PROFILE_COLORS[0];
  const selectedGrade = state.onboardingGrade || 'e1';
  const nameVal = state.onboardingName || '';

  appEl.innerHTML = `
    ${renderHeader(false)}
    <div class="card">
      <div class="section-title">はじめまして！プロフィールをつくろう</div>
      <form id="onboardingForm">
        <div class="field">
          <label for="onboardName">なまえ</label>
          <input id="onboardName" type="text" maxlength="20" placeholder="例: ゆうた" value="${esc(nameVal)}" required />
        </div>
        <div class="field">
          <label>いろ</label>
          <div class="color-row">
            ${PROFILE_COLORS.map(
              (c) => `
                <button type="button" class="color-swatch ${c === selectedColor ? 'selected' : ''}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>
              `
            ).join('')}
          </div>
        </div>
        <div class="field">
          <label for="onboardGrade">いつもの学年</label>
          <select id="onboardGrade">
            ${GRADES.map(
              (g) => `<option value="${g.id}" ${g.id === selectedGrade ? 'selected' : ''}>${esc(g.label)}</option>`
            ).join('')}
          </select>
        </div>
        <div class="actions">
          <button type="submit" class="btn btn-primary">はじめる</button>
        </div>
      </form>
    </div>
  `;

  const nameInput = document.getElementById('onboardName');
  nameInput.addEventListener('input', (e) => {
    state.onboardingName = e.target.value;
  });

  document.getElementById('onboardGrade').addEventListener('change', (e) => {
    state.onboardingGrade = e.target.value;
  });

  appEl.querySelectorAll('.color-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.onboardingColor = btn.dataset.color;
      render();
    });
  });

  document.getElementById('onboardingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return;
    await createProfile({
      name,
      color: state.onboardingColor || PROFILE_COLORS[0],
      gradeId: document.getElementById('onboardGrade').value
    });
    state.onboardingName = '';
    render();
  });
}

function renderHome() {
  const profile = state.currentProfile;
  const today = logicalDateKey();
  const profileReviews = state.reviews.filter((r) => r.profileId === profile.id);
  const dueReviews = profileReviews.filter((r) => r.dueDate <= today);
  const profileHistory = state.history.filter((h) => h.profileId === profile.id);

  const activeGrade = GRADES.find((g) => g.id === state.activeGradeId) || GRADES[0];

  const lastExportAt = state.meta?.lastExportAt || null;
  const historyCount = profileHistory.length;
  const daysSinceExport = lastExportAt
    ? (Date.now() - new Date(lastExportAt).getTime()) / (1000 * 60 * 60 * 24)
    : Infinity;
  const showBackupNotice = historyCount >= 50 && (!lastExportAt || daysSinceExport >= 30);

  appEl.innerHTML = `
    ${renderHeader(true)}

    ${
      dueReviews.length > 0
        ? `
          <div class="card review-card">
            <div>
              <div class="section-title">今日の復習 ${dueReviews.length}問</div>
              <div class="app-subtitle">まちがえた問題をもう一度チャレンジしよう</div>
            </div>
            <button type="button" class="btn btn-primary" id="startReviewBtn">復習する</button>
          </div>
        `
        : ''
    }

    <div class="grade-tabs" role="tablist">
      ${GRADES.map(
        (g) => `
          <button type="button" class="grade-tab ${g.id === activeGrade.id ? 'active' : ''}" data-grade="${g.id}">
            ${esc(g.label)}
          </button>
        `
      ).join('')}
    </div>

    <div class="unit-list">
      ${activeGrade.units
        .map((u, i) => {
          if (!u.available) {
            return `
              <div class="unit-row disabled">
                <span>${i + 1}. ${esc(u.name)}</span>
                <span class="unit-badge">準備中</span>
              </div>
            `;
          }
          const everCorrectCount = profileHistory.filter(
            (h) => h.unitId === u.id && h.everCorrect
          ).length;
          return `
            <button type="button" class="unit-row" data-unit-id="${esc(u.id)}">
              <span>${i + 1}. ${esc(u.name)}</span>
              <span class="progress-mini">${everCorrectCount}/100</span>
            </button>
          `;
        })
        .join('')}
    </div>

    <div class="card data-card">
      <div class="section-title">データ・バックアップ</div>
      <div>復習に保存中: ${profileReviews.length}件</div>
      <div>最後のバックアップ: ${esc(formatDate(lastExportAt))}</div>
      ${
        showBackupNotice
          ? `<div class="notice">学習記録がふえてきました。バックアップの書き出しがおすすめです。</div>`
          : ''
      }
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="exportBtn">バックアップを書き出す</button>
        <button type="button" class="btn btn-ghost" id="importBtn">バックアップを読み込む</button>
      </div>
    </div>

    ${renderModal()}
  `;

  const profileBtn = document.getElementById('openProfileModal');
  if (profileBtn) {
    profileBtn.addEventListener('click', () => {
      state.modal = {
        type: 'profiles',
        addOpen: false,
        newName: '',
        newColor: PROFILE_COLORS[state.profiles.length % PROFILE_COLORS.length],
        newGradeId: state.currentProfile?.gradeId || 'e1',
        deleteTargetId: null,
        deleteConsent: false
      };
      render();
    });
  }

  const reviewBtn = document.getElementById('startReviewBtn');
  if (reviewBtn) {
    reviewBtn.addEventListener('click', () => startScheduledReview());
  }

  appEl.querySelectorAll('.grade-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeGradeId = btn.dataset.grade;
      render();
    });
  });

  appEl.querySelectorAll('.unit-row[data-unit-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const unitId = btn.dataset.unitId;
      const unit = activeGrade.units.find((u) => u.id === unitId);
      if (unit?.available) startUnitDrill(unit);
    });
  });

  document.getElementById('exportBtn').addEventListener('click', handleExportBackup);
  document.getElementById('importBtn').addEventListener('click', openImportFilePicker);

  bindModalEvents();
}

function renderModal() {
  if (!state.modal) return '';

  if (state.modal.type === 'profiles') {
    const m = state.modal;
    const canAdd = state.profiles.length < MAX_PROFILES;
    const deleteTarget = m.deleteTargetId
      ? state.profiles.find((p) => p.id === m.deleteTargetId)
      : null;

    return `
      <div class="modal-backdrop" id="modalBackdrop">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="section-title">プロフィール</div>

          <div class="profile-list">
            ${state.profiles
              .map((p) => {
                const isCurrent = p.id === state.currentProfile?.id;
                return `
                  <div class="profile-row">
                    <button type="button" class="btn btn-ghost select-profile-btn" data-id="${esc(p.id)}" style="flex:1;justify-content:flex-start;">
                      <span class="profile-dot" style="background:${esc(p.color)}"></span>
                      <span>${esc(p.name)} (${esc(gradeLabel(p.gradeId))})${isCurrent ? ' ✓' : ''}</span>
                    </button>
                    <button type="button" class="btn btn-danger start-delete-btn" data-id="${esc(p.id)}">削除</button>
                  </div>
                `;
              })
              .join('')}
          </div>

          ${
            deleteTarget
              ? `
                <div class="card" style="margin-top:12px;">
                  <div class="section-title">「${esc(deleteTarget.name)}」を削除</div>
                  <div class="notice">この人の学習記録と復習データもすべて消えます。</div>
                  <label class="checkbox-row">
                    <input type="checkbox" id="deleteConsentCheck" ${m.deleteConsent ? 'checked' : ''} />
                    <span>記録もすべて削除することに同意する</span>
                  </label>
                  <div class="actions">
                    <button type="button" class="btn btn-ghost" id="cancelDeleteBtn">やめる</button>
                    <button type="button" class="btn btn-danger" id="confirmDeleteBtn" ${m.deleteConsent ? '' : 'disabled'}>削除する</button>
                  </div>
                </div>
              `
              : ''
          }

          ${
            m.addOpen
              ? `
                <form id="addProfileForm" style="margin-top:12px;">
                  <div class="section-title">あたらしいプロフィール</div>
                  <div class="field">
                    <label for="newProfileName">なまえ</label>
                    <input id="newProfileName" type="text" maxlength="20" value="${esc(m.newName)}" required />
                  </div>
                  <div class="field">
                    <label>いろ</label>
                    <div class="color-row">
                      ${PROFILE_COLORS.map(
                        (c) => `
                          <button type="button" class="color-swatch ${c === m.newColor ? 'selected' : ''}" data-new-color="${c}" style="background:${c}"></button>
                        `
                      ).join('')}
                    </div>
                  </div>
                  <div class="field">
                    <label for="newProfileGrade">いつもの学年</label>
                    <select id="newProfileGrade">
                      ${GRADES.map(
                        (g) => `<option value="${g.id}" ${g.id === m.newGradeId ? 'selected' : ''}>${esc(g.label)}</option>`
                      ).join('')}
                    </select>
                  </div>
                  <div class="actions">
                    <button type="button" class="btn btn-ghost" id="cancelAddBtn">もどる</button>
                    <button type="submit" class="btn btn-primary">追加する</button>
                  </div>
                </form>
              `
              : `
                <div class="actions" style="margin-top:12px;">
                  ${
                    canAdd
                      ? `<button type="button" class="btn btn-primary" id="openAddProfileBtn">プロフィールを追加</button>`
                      : `<span class="empty-note">プロフィールは最大${MAX_PROFILES}人までです</span>`
                  }
                  <button type="button" class="btn btn-ghost" id="closeModalBtn">閉じる</button>
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  if (state.modal.type === 'import') {
    const m = state.modal;
    return `
      <div class="modal-backdrop" id="modalBackdrop">
        <div class="modal" role="dialog" aria-modal="true">
          <div class="section-title">バックアップの読み込み</div>
          ${
            m.error
              ? `
                <div class="result wrong">
                  <div>読み込めませんでした</div>
                  <div class="result-sub">${esc(m.error)}</div>
                </div>
                <div class="actions">
                  <button type="button" class="btn btn-ghost" id="closeModalBtn">閉じる</button>
                </div>
              `
              : `
                <div>書き出した日: ${esc(formatDate(m.summary.exportedAt))}</div>
                <div>プロフィール数: ${m.summary.profileCount}件</div>
                <div>学習記録数: ${m.summary.historyCount}件</div>
                <div>復習数: ${m.summary.reviewCount}件</div>

                <label class="checkbox-row" style="margin-top:12px;">
                  <input type="checkbox" id="replaceConsentCheck" ${m.replaceConsent ? 'checked' : ''} />
                  <span>今のデータをすべて消して置き換えることに同意する</span>
                </label>

                <div class="actions">
                  <button type="button" class="btn btn-primary" id="importMergeBtn">合わせて取り込む</button>
                  <button type="button" class="btn btn-danger" id="importReplaceBtn" ${m.replaceConsent ? '' : 'disabled'}>置き換える</button>
                  <button type="button" class="btn btn-ghost" id="closeModalBtn">閉じる</button>
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  return '';
}

function bindModalEvents() {
  if (!state.modal) return;
  const backdrop = document.getElementById('modalBackdrop');
  if (backdrop) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        state.modal = null;
        render();
      }
    });
  }

  const closeBtn = document.getElementById('closeModalBtn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      state.modal = null;
      render();
    });
  }

  if (state.modal.type === 'profiles') {
    appEl.querySelectorAll('.select-profile-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await switchProfile(btn.dataset.id);
        state.modal = null;
        render();
      });
    });

    appEl.querySelectorAll('.start-delete-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.modal.deleteTargetId = btn.dataset.id;
        state.modal.deleteConsent = false;
        render();
      });
    });

    const delCheck = document.getElementById('deleteConsentCheck');
    if (delCheck) {
      delCheck.addEventListener('change', (e) => {
        state.modal.deleteConsent = e.target.checked;
        render();
      });
    }

    const cancelDel = document.getElementById('cancelDeleteBtn');
    if (cancelDel) {
      cancelDel.addEventListener('click', () => {
        state.modal.deleteTargetId = null;
        state.modal.deleteConsent = false;
        render();
      });
    }

    const confirmDel = document.getElementById('confirmDeleteBtn');
    if (confirmDel) {
      confirmDel.addEventListener('click', async () => {
        if (!state.modal.deleteConsent || !state.modal.deleteTargetId) return;
        const targetId = state.modal.deleteTargetId;
        state.modal = null;
        await deleteProfile(targetId);
        render();
      });
    }

    const openAdd = document.getElementById('openAddProfileBtn');
    if (openAdd) {
      openAdd.addEventListener('click', () => {
        state.modal.addOpen = true;
        render();
      });
    }

    const cancelAdd = document.getElementById('cancelAddBtn');
    if (cancelAdd) {
      cancelAdd.addEventListener('click', () => {
        state.modal.addOpen = false;
        render();
      });
    }

    const newNameEl = document.getElementById('newProfileName');
    if (newNameEl) {
      newNameEl.addEventListener('input', (e) => {
        state.modal.newName = e.target.value;
      });
    }

    const newGradeEl = document.getElementById('newProfileGrade');
    if (newGradeEl) {
      newGradeEl.addEventListener('change', (e) => {
        state.modal.newGradeId = e.target.value;
      });
    }

    appEl.querySelectorAll('[data-new-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.modal.newColor = btn.dataset.newColor;
        render();
      });
    });

    const addForm = document.getElementById('addProfileForm');
    if (addForm) {
      addForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = (state.modal.newName || '').trim();
        if (!name || state.profiles.length >= MAX_PROFILES) return;
        await createProfile({
          name,
          color: state.modal.newColor,
          gradeId: state.modal.newGradeId
        });
        state.modal = null;
        render();
      });
    }
  }

  if (state.modal.type === 'import') {
    const replaceCheck = document.getElementById('replaceConsentCheck');
    if (replaceCheck) {
      replaceCheck.addEventListener('change', (e) => {
        state.modal.replaceConsent = e.target.checked;
        render();
      });
    }

    const mergeBtn = document.getElementById('importMergeBtn');
    if (mergeBtn) {
      mergeBtn.addEventListener('click', async () => {
        try {
          await importBackup(state.modal.obj, 'merge');
          state.modal = null;
          await loadData();
          render();
        } catch (err) {
          state.modal.error = err?.message || '取り込みに失敗しました。';
          render();
        }
      });
    }

    const replaceBtn = document.getElementById('importReplaceBtn');
    if (replaceBtn) {
      replaceBtn.addEventListener('click', async () => {
        if (!state.modal.replaceConsent) return;
        try {
          await importBackup(state.modal.obj, 'replace');
          state.modal = null;
          await loadData();
          render();
        } catch (err) {
          state.modal.error = err?.message || '取り込みに失敗しました。';
          render();
        }
      });
    }
  }
}

function getAlternativesForChar(item) {
  const list = [];
  const add = (ch) => {
    if (ch && !list.includes(ch)) list.push(ch);
  };
  add(item.char);
  for (const a of item.alternatives || []) {
    add(a.char);
  }
  add('-');
  add('.');
  return list;
}

function renderDrill() {
  const d = state.drill;
  const q = d.questions[d.index];
  const total = d.questions.length;
  const unitId = q.unit || d.unitId || '';
  const showSpeak = isLowerElementary(unitId) && canSpeak();
  const figHtml = q.figure ? renderFigure(q.figure) : '';
  const pct = Math.round(((d.index + 1) / total) * 100);
  const chars = d.recognizedChars;
  const selectedItem =
    d.selectedCharIdx !== null && chars[d.selectedCharIdx] ? chars[d.selectedCharIdx] : null;

  appEl.innerHTML = `
    ${renderHeader(false)}
    <div class="drill-top">
      <button type="button" class="btn btn-ghost" id="quitDrillBtn">← やめる</button>
      <span>${esc(d.title)}</span>
      <span>${d.index + 1} / ${total}</span>
    </div>
    <div class="progress-bar">
      <div class="progress-fill" style="width:${pct}%"></div>
    </div>

    <div class="card question-card">
      <div class="question-text">${esc(q.question)}</div>
      ${showSpeak ? `<button type="button" class="btn btn-ghost speak-btn" id="speakBtn">よむ</button>` : ''}
      ${figHtml ? `<div class="figure-wrap">${figHtml}</div>` : ''}
    </div>

    <div class="pad-wrap">
      <canvas class="pad" id="drawPad"></canvas>
      ${
        d.feedback
          ? d.feedback.isCorrect
            ? `<div class="result-overlay correct" id="correctBanner"><div class="result-mark">○</div><div>せいかい！</div></div>`
            : `<div class="result-overlay wrong">
                 <div class="result-head">× 自分の答え: ${esc(d.feedback.userAnswer)} ／ 正解: ${esc(q.answer)}</div>
                 ${q.explanation ? `<div class="result-sub">${esc(q.explanation)}</div>` : ''}
                 <div class="result-sub">復習に保存したよ。明日また出すね</div>
               </div>`
          : ''
      }
    </div>

    <div class="read-row" id="readRow">
      <span class="read-label">よみとり:</span>
      ${
        chars.length === 0
          ? `<span class="read-empty">まだ</span>`
          : chars
              .map(
                (item, idx) =>
                  `<button type="button" class="read-char" data-char-idx="${idx}">${esc(item.char)}</button>`
              )
              .join('')
      }
    </div>

    ${
      selectedItem
        ? `
          <div class="alt-row" id="altRow">
            ${getAlternativesForChar(selectedItem)
              .map(
                (ch) => `<button type="button" class="alt-chip" data-alt-char="${esc(ch)}">${esc(ch)}</button>`
              )
              .join('')}
          </div>
        `
        : ''
    }

    <div class="bottom-slot">
    ${
      d.feedback
        ? d.feedback.isCorrect
          ? `<div class="actions"></div>`
          : `
            <div class="actions">
              <button type="button" class="btn btn-primary" id="nextQuestionBtn">次へ</button>
            </div>
          `
        : `
          <div class="actions">
            <button type="button" class="btn btn-ghost" id="undoStrokeBtn" ${d.strokes.length === 0 ? 'disabled' : ''}>1画戻す</button>
            <button type="button" class="btn btn-ghost" id="clearPadBtn" ${d.strokes.length === 0 ? 'disabled' : ''}>全部消す</button>
            <button type="button" class="btn btn-primary" id="submitAnswerBtn" ${chars.length === 0 ? 'disabled' : ''}>答える</button>
          </div>
        `
    }
    </div>
  `;

  document.getElementById('quitDrillBtn').addEventListener('click', () => {
    clearAutoAdvance();
    state.drill = null;
    state.screen = 'home';
    loadData().then(render);
  });

  const speakBtn = document.getElementById('speakBtn');
  if (speakBtn) {
    speakBtn.addEventListener('click', () => speak(q.question));
  }

  setupCanvas();
  bindReadoutEvents();

  if (d.feedback) {
    if (d.feedback.isCorrect) {
      document.getElementById('correctBanner')?.addEventListener('click', () => {
        advanceDrill();
      });
    } else {
      document.getElementById('nextQuestionBtn')?.addEventListener('click', () => {
        advanceDrill();
      });
    }
  } else {
    document.getElementById('undoStrokeBtn').addEventListener('click', () => {
      if (state.drill.strokes.length === 0) return;
      state.drill.strokes.pop();
      runRecognition();
      render();
    });

    document.getElementById('clearPadBtn').addEventListener('click', () => {
      state.drill.strokes = [];
      state.drill.recognizedChars = [];
      state.drill.selectedCharIdx = null;
      render();
    });

    document.getElementById('submitAnswerBtn').addEventListener('click', handleSubmitAnswer);
  }
}

function bindReadoutEvents() {
  appEl.querySelectorAll('.read-char[data-char-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.drill || state.drill.feedback) return;
      const idx = Number(btn.dataset.charIdx);
      state.drill.selectedCharIdx = state.drill.selectedCharIdx === idx ? null : idx;
      render();
    });
  });

  appEl.querySelectorAll('.alt-chip[data-alt-char]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.drill || state.drill.feedback) return;
      const idx = state.drill.selectedCharIdx;
      if (idx === null || !state.drill.recognizedChars[idx]) return;
      state.drill.recognizedChars[idx].char = btn.dataset.altChar;
      state.drill.selectedCharIdx = null;
      render();
    });
  });
}

function runRecognition() {
  if (!state.drill) return;
  if (state.drill.strokes.length === 0) {
    state.drill.recognizedChars = [];
    state.drill.selectedCharIdx = null;
    return;
  }
  const result = recognize(state.drill.strokes, STROKE_WIDTH) || [];
  state.drill.recognizedChars = result.map((item) => ({
    char: item.char,
    alternatives: Array.isArray(item.alternatives) ? item.alternatives : []
  }));
  state.drill.selectedCharIdx = null;
}

function setupCanvas() {
  const canvas = document.getElementById('drawPad');
  if (!canvas || !state.drill) return;

  canvas.style.width = '100%';
  canvas.style.height = `${PAD_HEIGHT}px`;
  canvas.style.touchAction = 'none';

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const cssWidth = Math.max(1, rect.width);
  const cssHeight = PAD_HEIGHT;

  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  function redraw() {
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // Subtle horizontal guide lines
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    [0.25, 0.5, 0.75].forEach((ratio) => {
      const y = Math.round(cssHeight * ratio) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssWidth, y);
      ctx.stroke();
    });
    ctx.restore();

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = STROKE_WIDTH;
    ctx.strokeStyle = '#111827';
    ctx.fillStyle = '#111827';

    for (const stroke of state.drill.strokes) {
      if (stroke.length === 0) continue;
      if (stroke.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke[0].x, stroke[0].y, STROKE_WIDTH / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(stroke[0].x, stroke[0].y);
      for (let i = 1; i < stroke.length; i++) {
        ctx.lineTo(stroke[i].x, stroke[i].y);
      }
      ctx.stroke();
    }
  }

  redraw();

  let activePointerId = null;

  function getPoint(e) {
    const r = canvas.getBoundingClientRect();
    return {
      x: e.clientX - r.left,
      y: e.clientY - r.top
    };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (!state.drill || state.drill.feedback) return;
    if (activePointerId !== null) return;
    e.preventDefault();
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (_) {
      // ignore if unsupported
    }
    const hint = canvas.parentElement?.querySelector('.pad-hint');
    if (hint) hint.remove();

    const pt = getPoint(e);
    state.drill.strokes.push([pt]);
    redraw();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activePointerId !== e.pointerId || !state.drill || state.drill.feedback) return;
    e.preventDefault();
    const stroke = state.drill.strokes[state.drill.strokes.length - 1];
    if (!stroke) return;
    const pt = getPoint(e);
    const prev = stroke[stroke.length - 1];
    stroke.push(pt);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = STROKE_WIDTH;
    ctx.strokeStyle = '#111827';
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  });

  function finishStroke(e) {
    if (activePointerId !== e.pointerId || !state.drill) return;
    activePointerId = null;
    runRecognition();
    updateAfterStrokeDOM();
  }

  canvas.addEventListener('pointerup', finishStroke);
  canvas.addEventListener('pointercancel', finishStroke);
}

function updateAfterStrokeDOM() {
  if (!state.drill) return;
  const d = state.drill;
  const readRow = document.getElementById('readRow');
  const chars = d.recognizedChars;

  if (readRow) {
    readRow.innerHTML = `
      <span class="read-label">よみとり:</span>
      ${
        chars.length === 0
          ? `<span class="read-empty">まだ</span>`
          : chars
              .map(
                (item, idx) =>
                  `<button type="button" class="read-char" data-char-idx="${idx}">${esc(item.char)}</button>`
              )
              .join('')
      }
    `;
  }

  const oldAlt = document.getElementById('altRow');
  if (oldAlt) oldAlt.remove();

  const undoBtn = document.getElementById('undoStrokeBtn');
  const clearBtn = document.getElementById('clearPadBtn');
  const submitBtn = document.getElementById('submitAnswerBtn');
  if (undoBtn) undoBtn.disabled = d.strokes.length === 0;
  if (clearBtn) clearBtn.disabled = d.strokes.length === 0;
  if (submitBtn) submitBtn.disabled = chars.length === 0;

  bindReadoutEvents();
}

function renderDone() {
  const done = state.done;
  const total = done.items.length;
  const correctCount = done.items.filter((i) => i.isCorrect).length;
  const wrongItems = done.items.filter((i) => !i.isCorrect);

  appEl.innerHTML = `
    ${renderHeader(false)}
    <div class="card">
      <div class="section-title">${esc(done.title)}</div>
      <div class="done-score">${total}問中 ${correctCount}問 正解</div>
    </div>

    <div>
      ${done.items
        .map(
          (item, idx) => `
            <div class="card done-item" data-done-idx="${idx}">
              <div>
                <span>${item.isCorrect ? '○' : '×'}</span>
                <span>${esc(item.question.question)}</span>
              </div>
              <div>
                <span>答え: ${esc(item.question.answer)}</span>
                ${!item.isCorrect ? `<span>（自分の答え: ${esc(item.userAnswer)}）</span>` : ''}
                <small>#${esc(item.question.id)}</small>
              </div>
              ${
                item.expanded && item.question.explanation
                  ? `<div class="result-sub">${esc(item.question.explanation)}</div>`
                  : ''
              }
            </div>
          `
        )
        .join('')}
    </div>

    <div class="actions">
      ${
        wrongItems.length > 0
          ? `<button type="button" class="btn btn-primary" id="retryWrongBtn">間違えた問題を今復習する</button>`
          : ''
      }
      <button type="button" class="btn btn-ghost" id="doneHomeBtn">ホームへ</button>
    </div>
  `;

  appEl.querySelectorAll('.done-item[data-done-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.doneIdx);
      const item = state.done.items[idx];
      if (!item || !item.question.explanation) return;
      if (item.isCorrect) {
        item.expanded = !item.expanded;
        render();
      }
    });
  });

  const retryBtn = document.getElementById('retryWrongBtn');
  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      startWrongReview(wrongItems.map((i) => i.question));
    });
  }

  document.getElementById('doneHomeBtn').addEventListener('click', async () => {
    state.done = null;
    state.screen = 'home';
    await loadData();
    render();
  });
}

function render() {
  appEl.classList.toggle('drill-screen', state.screen === 'drill');
  if (state.screen === 'onboarding') {
    renderOnboarding();
  } else if (state.screen === 'home') {
    renderHome();
  } else if (state.screen === 'drill') {
    renderDrill();
  } else if (state.screen === 'done') {
    renderDone();
  }
}

async function init() {
  requestPersistence();
  if ('serviceWorker' in navigator) {
    let reloading = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register('sw.js', { updateViaCache: 'none' })
      .then((registration) => registration.update())
      .catch(() => {});
  }
  await loadData();
  render();
}

init();
