import { SUBJECT_ORDER, SUBJECTS } from '../config/subjects.js';

export const PRINT_SUBJECTS = [
  { id: 'all', label: '五科綜合' },
  { id: 'chinese', label: '國文' },
  { id: 'english', label: '英文' },
  { id: 'math', label: '數學' },
  { id: 'science', label: '自然' },
  { id: 'social', label: '社會' }
];

export const PRINT_COUNTS = [10, 20, 30];

const VALID_SUBJECT_IDS = new Set(PRINT_SUBJECTS.map((item) => item.id));

export function escapePrintHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function choiceLetter(index) {
  return Number.isInteger(index) && index >= 0 ? String.fromCharCode(65 + index) : '—';
}

export function subjectLabel(subjectId) {
  if (subjectId === 'all') return '五科綜合';
  return SUBJECTS[subjectId]?.name ?? String(subjectId ?? '');
}

function isPrintableQuestion(question) {
  return Boolean(
    question
    && typeof question.question === 'string'
    && question.question.trim()
    && Array.isArray(question.choices)
    && question.choices.length >= 2
    && Number.isInteger(question.answer)
    && question.answer >= 0
    && question.answer < question.choices.length
    && SUBJECTS[question.subject]
  );
}

export function shuffleList(items, rng = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function generatePaperCode(date = new Date().toISOString().slice(0, 10), seq = 1) {
  const digits = String(date || new Date().toISOString().slice(0, 10)).replaceAll('-', '').slice(0, 8);
  const safeSeq = Math.max(1, Math.floor(Number(seq) || 1));
  return `${digits}-${String(safeSeq).padStart(2, '0')}`;
}

export function normalizePrintCount(count) {
  const parsed = Number(count);
  return PRINT_COUNTS.includes(parsed) ? parsed : 10;
}

export function normalizePrintSubject(subject) {
  return VALID_SUBJECT_IDS.has(subject) ? subject : 'all';
}

function pickBalancedAllSubjects(pool, count, rng, excludedSet = new Set()) {
  const perSubject = Math.floor(count / SUBJECT_ORDER.length);
  const selected = [];
  const usedIds = new Set();

  for (const id of SUBJECT_ORDER) {
    const subjectPool = pool.filter((q) => q.subject === id);
    const fresh = shuffleList(subjectPool.filter((q) => !excludedSet.has(q.id)), rng);
    const fallback = shuffleList(subjectPool.filter((q) => excludedSet.has(q.id)), rng);
    const ordered = [...fresh, ...fallback];
    for (const q of ordered.slice(0, perSubject)) {
      selected.push(q);
      usedIds.add(q.id);
    }
  }

  if (selected.length < count) {
    const remainingFresh = shuffleList(pool.filter((q) => !usedIds.has(q.id) && !excludedSet.has(q.id)), rng);
    const remainingFallback = shuffleList(pool.filter((q) => !usedIds.has(q.id) && excludedSet.has(q.id)), rng);
    for (const q of [...remainingFresh, ...remainingFallback]) {
      if (selected.length >= count) break;
      selected.push(q);
      usedIds.add(q.id);
    }
  }

  return shuffleList(selected, rng);
}

/**
 * Build a shuffled printable paper snapshot.
 * Both the Student Exam Sheet and Parent Answer Sheet consume this exact snapshot
 * so question order, numbering, and paperCode stay 100% synchronized.
 */
export function buildPrintPaper(questions = [], {
  subject = 'all',
  count = 10,
  date = new Date().toISOString().slice(0, 10),
  seq = 1,
  excludeQuestionIds = [],
  rng = Math.random
} = {}) {
  const normalizedSubject = normalizePrintSubject(subject);
  const requestedCount = normalizePrintCount(count);
  const validPool = (Array.isArray(questions) ? questions : []).filter(isPrintableQuestion);
  const excludedSet = new Set(Array.isArray(excludeQuestionIds) ? excludeQuestionIds : []);

  let selected;
  if (normalizedSubject === 'all') {
    selected = pickBalancedAllSubjects(validPool, requestedCount, rng, excludedSet);
  } else {
    const subjectPool = validPool.filter((q) => q.subject === normalizedSubject);
    const fresh = shuffleList(subjectPool.filter((q) => !excludedSet.has(q.id)), rng);
    const fallback = shuffleList(subjectPool.filter((q) => excludedSet.has(q.id)), rng);
    selected = [...fresh, ...fallback].slice(0, requestedCount);
  }

  const subjectBreakdown = Object.fromEntries(
    SUBJECT_ORDER.map((id) => [id, selected.filter((q) => q.subject === id).length])
  );
  const safeDate = String(date || new Date().toISOString().slice(0, 10));

  return {
    paperCode: generatePaperCode(safeDate, seq),
    subject: normalizedSubject,
    subjectLabel: subjectLabel(normalizedSubject),
    requestedCount,
    count: selected.length,
    date: safeDate,
    subjectBreakdown,
    questions: selected
  };
}

function renderQuestionMaterialHtml(question) {
  const passageHtml = question.passage
    ? `<div class="print-passage">${escapePrintHtml(question.passage)}</div>`
    : '';
  const tableHtml = question.table && Array.isArray(question.table.headers) && Array.isArray(question.table.rows)
    ? `<table class="print-table"><thead><tr>${question.table.headers.map((h) => `<th scope="col">${escapePrintHtml(h)}</th>`).join('')}</tr></thead><tbody>${question.table.rows.map((row) => `<tr>${row.map((cell) => `<td>${escapePrintHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '';
  return `${passageHtml}${tableHtml}`;
}

function choicesAreCompact(choices = []) {
  return choices.every((choice) => String(choice ?? '').length <= 16);
}

/**
 * Student Exam Sheet (A4, ZERO answers, ZERO explanations, ZERO hints).
 */
export function renderExamSheetHtml(paper) {
  if (!paper || !Array.isArray(paper.questions) || paper.questions.length === 0) {
    return '<section class="print-sheet print-sheet-exam"><p>目前沒有可列印的題目。</p></section>';
  }

  const questionsHtml = paper.questions.map((question, index) => {
    const num = index + 1;
    const subj = subjectLabel(question.subject);
    const topic = question.topic ? `・${question.topic}` : '';
    const compact = choicesAreCompact(question.choices);
    const choicesHtml = question.choices.map((choice, cIndex) => (
      `<li class="print-choice"><span class="print-choice-label">(${choiceLetter(cIndex)})</span><span class="print-choice-text">${escapePrintHtml(choice)}</span></li>`
    )).join('');

    return `<article class="print-question" data-question-number="${num}">
      <div class="print-question-head">
        <span class="print-answer-blank" aria-label="作答欄">（　）</span>
        <strong class="print-question-num">${num}.</strong>
        <span class="print-question-tag">[${escapePrintHtml(subj)}${escapePrintHtml(topic)}]</span>
      </div>
      ${renderQuestionMaterialHtml(question)}
      <p class="print-question-stem">${escapePrintHtml(question.question)}</p>
      <ol class="print-choices ${compact ? 'is-compact' : ''}">${choicesHtml}</ol>
    </article>`;
  }).join('');

  return `<section class="print-sheet print-sheet-exam" data-sheet-kind="exam" data-paper-code="${escapePrintHtml(paper.paperCode)}">
    <header class="print-sheet-header">
      <div class="print-sheet-title-row">
        <h1>116 國中教育會考・紙本練習卷（考題卷）</h1>
        <span class="print-paper-code">卷號：${escapePrintHtml(paper.paperCode)}</span>
      </div>
      <div class="print-meta-row">
        <span>科目：<strong>${escapePrintHtml(paper.subjectLabel)}</strong></span>
        <span>題數：<strong>${paper.count} 題</strong></span>
        <span>日期：<strong>${escapePrintHtml(paper.date)}</strong></span>
      </div>
      <div class="print-student-row">
        <span>姓名：____________________</span>
        <span>座號：__________</span>
        <span>得分：__________ / 100</span>
      </div>
    </header>
    <div class="print-questions-list">${questionsHtml}</div>
    <footer class="print-sheet-footer">
      <span>116 會考大冒險・紙本考題卷（無答案）</span>
      <span>卷號 ${escapePrintHtml(paper.paperCode)}・共 ${paper.count} 題</span>
    </footer>
  </section>`;
}

/**
 * Parent Answer & Explanation Sheet (A4, quick answer table + full explanations
 * for the EXACT SAME shuffled question set).
 */
export function renderAnswerSheetHtml(paper) {
  if (!paper || !Array.isArray(paper.questions) || paper.questions.length === 0) {
    return '<section class="print-sheet print-sheet-answer"><p>目前沒有可列印的詳解資料。</p></section>';
  }

  const chunkSize = 10;
  const quickRows = [];
  for (let start = 0; start < paper.questions.length; start += chunkSize) {
    const slice = paper.questions.slice(start, start + chunkSize);
    const headerCells = slice.map((_, offset) => `<th scope="col">${start + offset + 1}</th>`).join('');
    const answerCells = slice.map((q) => `<td>${choiceLetter(q.answer)}</td>`).join('');
    quickRows.push(`
      <table class="print-quick-table">
        <thead><tr><th scope="row" class="print-quick-label">題號</th>${headerCells}</tr></thead>
        <tbody><tr><th scope="row" class="print-quick-label">正解</th>${answerCells}</tr></tbody>
      </table>
    `);
  }

  const detailsHtml = paper.questions.map((question, index) => {
    const num = index + 1;
    const subj = subjectLabel(question.subject);
    const topic = question.topic ? `・${question.topic}` : '';
    const answerKey = choiceLetter(question.answer);
    const answerText = question.choices[question.answer] ?? '';
    const domain = question.domain ?? question.examProfile?.domain ?? question.chapter ?? '';
    const competency = question.competency ?? question.examProfile?.competency ?? '';
    const metaParts = [domain, competency].filter(Boolean);

    return `<article class="print-answer-item" data-question-number="${num}">
      <div class="print-answer-head">
        <strong>第 ${num} 題</strong>
        <span class="print-question-tag">[${escapePrintHtml(subj)}${escapePrintHtml(topic)}]</span>
        <span class="print-answer-badge">正解：(${answerKey}) ${escapePrintHtml(answerText)}</span>
      </div>
      <p class="print-answer-stem">題目：${escapePrintHtml(question.question)}</p>
      <p class="print-answer-explanation"><strong>解析：</strong>${escapePrintHtml(question.explanation ?? '（無解析）')}</p>
      ${metaParts.length ? `<p class="print-answer-meta">考點：${escapePrintHtml(metaParts.join('・'))}</p>` : ''}
    </article>`;
  }).join('');

  return `<section class="print-sheet print-sheet-answer" data-sheet-kind="answer" data-paper-code="${escapePrintHtml(paper.paperCode)}">
    <header class="print-sheet-header">
      <div class="print-sheet-title-row">
        <h1>116 國中教育會考・解答與詳解卷（家長用）</h1>
        <span class="print-paper-code">卷號：${escapePrintHtml(paper.paperCode)}</span>
      </div>
      <div class="print-meta-row">
        <span>科目：<strong>${escapePrintHtml(paper.subjectLabel)}</strong></span>
        <span>題數：<strong>${paper.count} 題</strong></span>
        <span>日期：<strong>${escapePrintHtml(paper.date)}</strong></span>
      </div>
    </header>
    <section class="print-quick-key">
      <h2>快速對答案表</h2>
      ${quickRows.join('')}
    </section>
    <section class="print-explanations">
      <h2>逐題詳解</h2>
      ${detailsHtml}
    </section>
    <footer class="print-sheet-footer">
      <span>116 會考大冒險・家長詳解卷（對應同卷號考題卷）</span>
      <span>卷號 ${escapePrintHtml(paper.paperCode)}・共 ${paper.count} 題</span>
    </footer>
  </section>`;
}
