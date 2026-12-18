import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRINT_COUNTS,
  PRINT_SUBJECTS,
  buildPrintPaper,
  choiceLetter,
  escapePrintHtml,
  generatePaperCode,
  renderAnswerSheetHtml,
  renderExamSheetHtml
} from '../js/core/print-paper.js';
import { renderPrintBuilder } from '../js/ui/print-view.js';
import { renderAppShell } from '../js/ui/app-shell.js';

function loadAllQuestions() {
  const files = ['data/questions.json', 'data/cap-practice.json'];
  const manifest = JSON.parse(readFileSync('public/question-packs/manifest.json', 'utf8'));
  for (const pack of manifest.packs) {
    if (pack.enabled !== false) files.push(`public/question-packs/${pack.file}`);
  }
  return files.flatMap((file) => JSON.parse(readFileSync(file, 'utf8')));
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL_QUESTIONS = loadAllQuestions();

describe('print-paper pure helper (722-question bank)', () => {
  it('loads all 722 five-subject questions and exposes expected subjects and counts', () => {
    assert.equal(ALL_QUESTIONS.length, 722);
    assert.deepEqual(
      PRINT_SUBJECTS.map((s) => s.label),
      ['五科綜合', '國文', '英文', '數學', '自然', '社會']
    );
    assert.deepEqual(PRINT_COUNTS, [10, 20, 30]);
  });

  it('builds balanced shuffled 5-subject papers for 10, 20, and 30 questions', () => {
    for (const count of PRINT_COUNTS) {
      const paper = buildPrintPaper(ALL_QUESTIONS, {
        subject: 'all',
        count,
        date: '2026-12-18',
        rng: mulberry32(100 + count)
      });
      assert.equal(paper.count, count);
      assert.equal(paper.subjectLabel, '五科綜合');
      assert.equal(paper.date, '2026-12-18');
      assert.match(paper.paperCode, /^20261218-\d{2}$/);
      assert.equal(generatePaperCode('2026-12-18', 1), '20261218-01');
      assert.equal(generatePaperCode('2026-12-18', 12), '20261218-12');
      assert.equal(new Set(paper.questions.map((q) => q.id)).size, count);

      const expectedPerSubject = count / 5;
      for (const subjectId of ['chinese', 'english', 'math', 'science', 'social']) {
        assert.equal(paper.subjectBreakdown[subjectId], expectedPerSubject);
      }
    }
  });

  it('builds single-subject shuffled papers for every subject', () => {
    for (const subjectId of ['chinese', 'english', 'math', 'science', 'social']) {
      const p1 = buildPrintPaper(ALL_QUESTIONS, { subject: subjectId, count: 20, rng: mulberry32(1) });
      const p2 = buildPrintPaper(ALL_QUESTIONS, { subject: subjectId, count: 20, rng: mulberry32(2) });
      assert.equal(p1.count, 20);
      assert.ok(p1.questions.every((q) => q.subject === subjectId));
      assert.notDeepEqual(
        p1.questions.map((q) => q.id),
        p2.questions.map((q) => q.id),
        'different shuffles should produce different question order'
      );
    }
  });

  it('excludes previous question IDs on reshuffle and falls back only when pool is exhausted', () => {
    const first = buildPrintPaper(ALL_QUESTIONS, {
      subject: 'all',
      count: 20,
      date: '2026-12-18',
      seq: 1,
      rng: mulberry32(11)
    });
    const firstIds = new Set(first.questions.map((q) => q.id));
    const second = buildPrintPaper(ALL_QUESTIONS, {
      subject: 'all',
      count: 20,
      date: '2026-12-18',
      seq: 2,
      excludeQuestionIds: [...firstIds],
      rng: mulberry32(12)
    });
    assert.equal(first.paperCode, '20261218-01');
    assert.equal(second.paperCode, '20261218-02');
    assert.equal(second.count, 20);
    const overlap = second.questions.filter((q) => firstIds.has(q.id));
    assert.equal(overlap.length, 0, 'should have zero overlap when plenty of fresh questions remain');

    // Fallback check when pool has fewer fresh questions than requested count
    const tinyPool = ALL_QUESTIONS.filter((q) => q.subject === 'math').slice(0, 12);
    const excluded = tinyPool.slice(0, 8).map((q) => q.id);
    const fallbackPaper = buildPrintPaper(tinyPool, {
      subject: 'math',
      count: 10,
      date: '2026-12-18',
      seq: 3,
      excludeQuestionIds: excluded,
      rng: mulberry32(13)
    });
    assert.equal(fallbackPaper.count, 10);
    const freshInResult = fallbackPaper.questions.filter((q) => !excluded.includes(q.id));
    assert.equal(freshInResult.length, 4, 'should include all 4 fresh questions before falling back');
  });

  it('renders Student Exam Sheet with header, choices, passages/tables, and ZERO answers or explanations', () => {
    const sampleWithSpecials = [
      {
        id: 'TEST-1',
        subject: 'chinese',
        topic: '閱讀理解',
        question: '這段文字的主旨為何？',
        passage: '這是一段測試閱讀文章。',
        choices: ['選項一', '選項二', '選項三', '選項四'],
        answer: 2,
        explanation: 'UNIQUE_EXPLANATION_TOKEN_1',
        hint1: 'UNIQUE_HINT1_TOKEN_1',
        hint2: 'UNIQUE_HINT2_TOKEN_1'
      },
      {
        id: 'TEST-2',
        subject: 'science',
        topic: '資料判讀',
        question: '依下表判斷何者正確？',
        table: { headers: ['項目', '數值'], rows: [['甲', '10'], ['乙', '20']] },
        choices: ['甲較大', '乙較大', '相等', '無法判斷'],
        answer: 1,
        explanation: 'UNIQUE_EXPLANATION_TOKEN_2',
        hint1: 'UNIQUE_HINT1_TOKEN_2',
        hint2: 'UNIQUE_HINT2_TOKEN_2'
      }
    ];
    const paper = buildPrintPaper(sampleWithSpecials, {
      subject: 'all',
      count: 10,
      date: '2026-12-18',
      rng: mulberry32(42)
    });

    const examHtml = renderExamSheetHtml(paper);
    assert.ok(examHtml.includes('紙本練習卷（考題卷）'));
    assert.ok(examHtml.includes(paper.paperCode));
    assert.ok(examHtml.includes('2026-12-18'));
    assert.ok(examHtml.includes('姓名：'));
    assert.ok(examHtml.includes('得分：'));
    assert.ok(examHtml.includes('這是一段測試閱讀文章。'));
    assert.ok(examHtml.includes('<table class="print-table">'));
    assert.ok(examHtml.includes('(A)'));
    assert.ok(examHtml.includes('(D)'));

    // ZERO answers, explanations, or hints in Student Exam Sheet
    assert.ok(!examHtml.includes('UNIQUE_EXPLANATION_TOKEN_1'));
    assert.ok(!examHtml.includes('UNIQUE_EXPLANATION_TOKEN_2'));
    assert.ok(!examHtml.includes('UNIQUE_HINT1_TOKEN_1'));
    assert.ok(!examHtml.includes('UNIQUE_HINT2_TOKEN_1'));
    assert.ok(!examHtml.includes('快速對答案表'));
    assert.ok(!examHtml.includes('正解：'));
  });

  it('renders Parent Answer & Explanation Sheet synchronized to the EXACT SAME shuffled paper', () => {
    const paper = buildPrintPaper(ALL_QUESTIONS, {
      subject: 'all',
      count: 20,
      date: '2026-12-18',
      rng: mulberry32(777)
    });
    const examHtml = renderExamSheetHtml(paper);
    const answerHtml = renderAnswerSheetHtml(paper);

    assert.ok(examHtml.includes(paper.paperCode));
    assert.ok(answerHtml.includes(paper.paperCode));
    assert.ok(answerHtml.includes('快速對答案表'));
    assert.ok(answerHtml.includes('逐題詳解'));

    paper.questions.forEach((question, index) => {
      const num = index + 1;
      const letter = choiceLetter(question.answer);
      assert.ok(answerHtml.includes(`data-question-number="${num}"`));
      assert.ok(answerHtml.includes(`第 ${num} 題`));
      assert.ok(answerHtml.includes(`正解：(${letter})`));
      if (question.explanation) {
        const snippet = escapePrintHtml(question.explanation.slice(0, 12));
        assert.ok(answerHtml.includes(snippet), `missing explanation for Q${num}`);
      }
    });
  });

  it('renders worksheet builder UI with dual print buttons and preserves existing shell/lobby contracts', () => {
    const paper = buildPrintPaper(ALL_QUESTIONS, { subject: 'math', count: 10, rng: mulberry32(9) });
    const builderHtml = renderPrintBuilder({
      subject: 'math',
      count: 10,
      paper,
      totalBankCount: ALL_QUESTIONS.length
    });
    assert.ok(builderHtml.includes('📄 列印考題卷（給小孩・無答案）'));
    assert.ok(builderHtml.includes('✅ 列印詳解卷（給大人・含解析）'));
    assert.ok(builderHtml.includes('🔄 換一組（排除上一組）'));
    assert.ok(builderHtml.includes('五科綜合'));
    assert.ok(builderHtml.includes('10 題'));
    assert.ok(builderHtml.includes('20 題'));
    assert.ok(builderHtml.includes('30 題'));

    // Verify app-shell keeps exactly 4 primary nav links
    const shellHtml = renderAppShell('<section>ok</section>', '#/print');
    const navMatches = shellHtml.match(/class="jh-section-nav"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
    const linkLabels = [...navMatches.matchAll(/<a [^>]*>(.*?)<\/a>/g)].map((m) => m[1]);
    assert.deepEqual(linkLabels, ['今日', '模考', '錯題', '更多']);

    // Verify lobby source keeps 2 links inside .today-study-shortcuts and links to #/print
    const viewsSource = readFileSync('js/ui/views.js', 'utf8');
    const shortcutsHtml = viewsSource.match(/class="today-study-shortcuts"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
    const shortcutCount = [...shortcutsHtml.matchAll(/<a /g)].length;
    assert.equal(shortcutCount, 2);
    assert.ok(viewsSource.includes('href="#/print"'));
  });

  it('defines A4 portrait @page, print media overrides, and keeps nav.jhsee-hub-bar intact', () => {
    const css = readFileSync('css/app.css', 'utf8');
    const indexHtml = readFileSync('index.html', 'utf8');
    assert.match(css, /@page\s*\{[^}]*size:\s*A4 portrait;[^}]*margin:\s*12mm;/s);
    assert.ok(css.includes('@media print'));
    assert.ok(css.includes('break-inside:avoid'));
    assert.ok(css.includes('font-size:11.5pt'));
    assert.ok(css.includes('min-height:48px'));
    assert.ok(indexHtml.includes('<nav class="jhsee-hub-bar"'));
  });
});
