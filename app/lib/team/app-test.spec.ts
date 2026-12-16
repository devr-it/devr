import { describe, expect, it } from 'vitest';
import { appTestAlert, isAppTestResult, summarizeAppTest, type AppTestResult } from './app-test';

const base: AppTestResult = {
  pages: [
    { path: '/', title: 'Home', clicks: 3, form: true, blank: false },
    { path: '/about', title: '', clicks: 1, form: false, blank: false },
  ],
  clicks: 4,
  forms: 1,
  problems: [],
};

describe('app test summary', () => {
  it('reports coverage when nothing broke', () => {
    expect(summarizeAppTest(base)).toEqual({ passed: true, detail: 'Tested 2 pages, 4 clicks, 1 form: no problems' });
  });

  it('leads with the first problem and builds an alert for auto-fix', () => {
    const result = { ...base, problems: [{ kind: 'error' as const, message: 'boom', path: '/about' }] };
    expect(summarizeAppTest(result)).toEqual({
      passed: false,
      detail: '1 problem found (2 pages, 4 clicks, 1 form): boom',
    });

    const alert = appTestAlert(result);
    expect(alert.source).toBe('preview');
    expect(alert.content).toContain('- Error on /about: boom');
    expect(alert.content).toContain('/ (Home), /about');
  });

  it('accepts only well-formed results', () => {
    expect(isAppTestResult(base)).toBe(true);
    expect(isAppTestResult({ pages: 'x' })).toBe(false);
    expect(isAppTestResult(null)).toBe(false);
  });
});
