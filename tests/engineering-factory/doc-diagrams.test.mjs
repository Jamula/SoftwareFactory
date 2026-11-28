import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DOC_DIAGRAM_SPECS,
  escapeXml,
  generateAllDocDiagrams,
  validateRenderedSvg,
  verifyDocDiagramsAndMarkdown
} from '../../scripts/render-doc-diagrams.mjs';

test('verifies all 32 mobile-ready SVG diagrams match deterministic specs and zero raw Mermaid fences remain', () => {
  assert.equal(DOC_DIAGRAM_SPECS.length, 32);
  const summary = verifyDocDiagramsAndMarkdown();
  assert.deepEqual(summary, {
    valid: true,
    reason: 'DOC_DIAGRAMS_VERIFIED',
    diagramCount: 32,
    markdownFilesChecked: summary.markdownFilesChecked
  });
  assert.ok(summary.markdownFilesChecked >= 16);
});

test('validateRenderedSvg enforces opaque light background, viewBox parity, XML escaping, and zero script/external URLs', () => {
  const validSample = generateAllDocDiagrams({ write: false })[0].svg;
  const ok = validateRenderedSvg(validSample, 'sample');
  assert.equal(ok.valid, true);

  assert.equal(validateRenderedSvg('', 'empty').valid, false);
  assert.match(validateRenderedSvg('<svg></svg>', 'bad-root').reason, /^INVALID_SVG_ROOT:/);

  const missingBg = validSample.replace('fill="#f4f7fa"', 'fill="transparent"');
  assert.match(validateRenderedSvg(missingBg, 'no-bg').reason, /^MISSING_OPAQUE_BACKGROUND:/);

  const withScript = validSample.replace('</g>', '<script>alert(1)</script></g>');
  assert.match(validateRenderedSvg(withScript, 'script').reason, /^UNSAFE_EXTERNAL_OR_SCRIPT_CONTENT:/);

  const withExternal = validSample.replace('</desc>', ' https://evil.example/x.png</desc>');
  assert.match(validateRenderedSvg(withExternal, 'ext').reason, /^UNSAFE_EXTERNAL_OR_SCRIPT_CONTENT:/);

  const withUnescapedAmp = validSample.replace('</desc>', ' A & B</desc>');
  assert.match(validateRenderedSvg(withUnescapedAmp, 'amp').reason, /^UNESCAPED_AMPERSAND:/);

  const withBrokenTag = validSample.replace('</desc>', '</title>');
  assert.match(validateRenderedSvg(withBrokenTag, 'tag').reason, /^MISMATCHED_CLOSING_TAG:/);

  assert.equal(escapeXml('a < b & c >= "d" \'e\''), 'a &lt; b &amp; c &gt;= &quot;d&quot; &apos;e&apos;');
});

test('verifyDocDiagramsAndMarkdown fails closed on raw Mermaid fences, broken SVG links, empty alt text, or stale diagrams', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'sf-doc-diagrams-'));
  try {
    assert.deepEqual(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }), {
      valid: false,
      reason: 'DIAGRAM_DIR_MISSING'
    });

    const generated = generateAllDocDiagrams({ repoRoot: tempRoot, write: true });
    mkdirSync(join(tempRoot, 'docs'), { recursive: true });
    mkdirSync(join(tempRoot, 'agents'), { recursive: true });

    const allLinks = generated.map((g) => `![${g.alt}](${g.relPath})`).join('\n\n');
    writeFileSync(join(tempRoot, 'README.md'), `# Root\n\n${allLinks}\n`, 'utf8');
    assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);

    // Raw ```mermaid fence fails closed on mobile regression guard
    writeFileSync(join(tempRoot, 'docs/guide.md'), '# Guide\n\n```mermaid\nflowchart LR\n  A --> B\n```\n', 'utf8');
    assert.equal(
      verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
      'RAW_MERMAID_FENCE_PRESENT:docs/guide.md'
    );

    // Broken relative SVG link fails closed
    writeFileSync(join(tempRoot, 'docs/guide.md'), '# Guide\n\n![Missing](images/diagrams/does-not-exist.svg)\n', 'utf8');
    assert.equal(
      verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
      'BROKEN_IMAGE_PATH:docs/guide.md:images/diagrams/does-not-exist.svg'
    );

    // Empty alt text fails closed
    writeFileSync(join(tempRoot, 'docs/guide.md'), `# Guide\n\n![](images/diagrams/${generated[0].id}.svg)\n`, 'utf8');
    assert.equal(
      verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
      `EMPTY_IMAGE_ALT:docs/guide.md:images/diagrams/${generated[0].id}.svg`
    );

    // Clean guide passes, then stale SVG fails closed
    writeFileSync(join(tempRoot, 'docs/guide.md'), '# Guide\n', 'utf8');
    assert.equal(verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).valid, true);

    writeFileSync(join(tempRoot, generated[0].relPath), `${generated[0].svg}<!-- drift -->`, 'utf8');
    assert.equal(
      verifyDocDiagramsAndMarkdown({ repoRoot: tempRoot }).reason,
      `STALE_DIAGRAM_FILE:${generated[0].relPath}`
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
