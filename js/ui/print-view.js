import { SUBJECT_ORDER, SUBJECTS } from '../config/subjects.js';
import {
  PRINT_COUNTS,
  PRINT_SUBJECTS,
  escapePrintHtml,
  renderAnswerSheetHtml,
  renderExamSheetHtml
} from '../core/print-paper.js';

function bottomNav(active = 'profile') {
  const items = [
    ['home', '#/', '⌂', '首頁'], ['worlds', '#/world/math', '⌁', '關卡'],
    ['revenge', '#/revenge', '⚔', '復仇'], ['analysis', '#/analysis', '▥', '分析'],
    ['profile', '#/profile', '♙', '我的']
  ];
  return `<nav class="bottom-nav" aria-label="主要導覽">${items.map(([id, href, icon, label]) => `<a href="${href}" class="${active === id ? 'active' : ''}"><span>${icon}</span>${label}</a>`).join('')}</nav>`;
}

function formatBreakdown(paper) {
  if (!paper || paper.subject !== 'all') return '';
  const parts = SUBJECT_ORDER
    .map((id) => ({ id, count: paper.subjectBreakdown?.[id] ?? 0 }))
    .filter((item) => item.count > 0)
    .map((item) => `${SUBJECTS[item.id].name} ${item.count}`);
  return parts.length ? `（${parts.join('・')}）` : '';
}

export function renderPrintBuilder({
  subject = 'all',
  count = 10,
  paper = null,
  totalBankCount = 0,
  previewMode = 'exam'
} = {}) {
  const safePreview = previewMode === 'answer' ? 'answer' : 'exam';
  const breakdownText = formatBreakdown(paper);

  return `<div class="app-shell print-builder-page">
    <header class="page-header">
      <a href="#/" aria-label="回首頁">←</a>
      <div>
        <span class="eyebrow">A4 PRINT WORKSHEET</span>
        <h1>A4 紙本考卷與詳解列印</h1>
      </div>
      <span></span>
    </header>

    <section class="print-builder-card jh-card" aria-label="紙本考卷設定">
      <p class="print-builder-intro">從全站 <strong>${totalBankCount}</strong> 題五科題庫隨機抽題，先印「考題卷」給小孩寫，再印「詳解卷」給大人對答案。兩份試卷會使用<strong>完全相同的題目與題號</strong>。</p>

      <div class="print-control-group">
        <span class="print-control-label">選擇科目</span>
        <div class="print-option-grid" role="group" aria-label="選擇列印科目">
          ${PRINT_SUBJECTS.map((item) => `<button type="button" class="print-option-btn ${subject === item.id ? 'is-selected' : ''}" data-action="print-set-subject" data-subject="${item.id}" aria-pressed="${subject === item.id}">${escapePrintHtml(item.label)}</button>`).join('')}
        </div>
      </div>

      <div class="print-control-group">
        <span class="print-control-label">選擇題數</span>
        <div class="print-count-grid" role="group" aria-label="選擇列印題數">
          ${PRINT_COUNTS.map((n) => `<button type="button" class="print-option-btn ${Number(count) === n ? 'is-selected' : ''}" data-action="print-set-count" data-count="${n}" aria-pressed="${Number(count) === n}">${n} 題</button>`).join('')}
        </div>
      </div>

      <div class="print-set-status" role="status">
        <div>
          <strong>目前試卷：${paper ? `${escapePrintHtml(paper.subjectLabel)}・${paper.count} 題${escapePrintHtml(breakdownText)}` : '尚未抽題'}</strong>
          <small>${paper ? `卷號 ${escapePrintHtml(paper.paperCode)}・日期 ${escapePrintHtml(paper.date)}・兩顆列印按鈕共用同一份亂數題組` : '請選擇科目與題數'}</small>
        </div>
        <button type="button" class="secondary-button print-shuffle-btn" data-action="print-reshuffle">🔄 換一組（排除上一組）</button>
      </div>

      <div class="print-action-grid">
        <button type="button" class="primary-button print-action-btn print-action-exam" data-action="print-exam-sheet" ${paper?.count ? '' : 'disabled'}>
          📄 列印考題卷（給小孩・無答案）
        </button>
        <button type="button" class="secondary-button print-action-btn print-action-answer" data-action="print-answer-sheet" ${paper?.count ? '' : 'disabled'}>
          ✅ 列印詳解卷（給大人・含解析）
        </button>
      </div>

      <p class="print-tip">💡 列印提示：瀏覽器列印視窗請選擇 <strong>A4 直式</strong>、取消勾選「頁首與頁尾」版面最乾淨；也可直接另存為 PDF。</p>
    </section>

    ${paper?.count ? `<details class="home-extra print-preview-disclosure">
      <summary>預覽這份試卷內容（卷號 ${escapePrintHtml(paper.paperCode)}・共 ${paper.count} 題）</summary>
      <div class="print-preview-tabs" role="tablist" aria-label="預覽模式">
        <button type="button" class="print-option-btn ${safePreview === 'exam' ? 'is-selected' : ''}" data-action="print-preview-mode" data-mode="exam" aria-pressed="${safePreview === 'exam'}">📄 考題卷預覽（無答案）</button>
        <button type="button" class="print-option-btn ${safePreview === 'answer' ? 'is-selected' : ''}" data-action="print-preview-mode" data-mode="answer" aria-pressed="${safePreview === 'answer'}">✅ 詳解卷預覽（含解析）</button>
      </div>
      <div class="print-preview-stage">
        ${safePreview === 'answer' ? renderAnswerSheetHtml(paper) : renderExamSheetHtml(paper)}
      </div>
    </details>` : ''}

    ${bottomNav('profile')}
  </div>`;
}
