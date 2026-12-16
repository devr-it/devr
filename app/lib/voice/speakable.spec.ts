import { describe, expect, it } from 'vitest';
import { speakableText } from './speakable';

describe('speakableText', () => {
  it('drops code, actions and markup', () => {
    const reply = `I added a sign-in page and protected the dashboard.

\`\`\`ts
const secret = 1;
\`\`\`
<devrArtifact id="x" title="y"><devrAction type="file" filePath="a.ts">code</devrAction></devrArtifact>
## Next steps
- Try it`;

    expect(speakableText(reply)).toBe('I added a sign-in page and protected the dashboard. Try it');
  });

  it('keeps replies short', () => {
    const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i}.`).join(' ');
    expect(speakableText(long).length).toBeLessThanOrEqual(420);
    expect(speakableText(long).startsWith('This is sentence number 0.')).toBe(true);
  });

  it('reads links by their text and handles Arabic punctuation', () => {
    expect(speakableText('See [the docs](https://x.y) now.')).toBe('See the docs now.');
    expect(speakableText('هل تريد صفحة دخول؟ سأضيفها.')).toBe('هل تريد صفحة دخول؟ سأضيفها.');
  });

  it('returns nothing for code-only replies', () => {
    expect(speakableText('```js\nx()\n```')).toBe('');
  });
});
