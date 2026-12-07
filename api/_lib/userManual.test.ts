import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALWAYS_MODULES,
  EDIE_PAGES,
  MODULE_CHAR_CAP,
  MODULE_SUMMARIES,
  PAGE_MODULES,
  getManualForPage,
  listManualModules,
  loadManualModule,
  modulesForPage,
} from './userManual';

// Vitest runs from src/, so point at the repo's manual explicitly.
const MANUAL_DIR = join(__dirname, '..', '..', 'docs', 'user-manual');

afterEach(() => vi.restoreAllMocks());

describe('page -> manual mapping (the real manual)', () => {
  const modules = listManualModules(MANUAL_DIR);

  it('finds the manual', () => {
    expect(modules).toContain('case-manager');
    expect(modules.length).toBeGreaterThan(5);
  });

  it('maps every page to modules that exist and have content', () => {
    for (const page of EDIE_PAGES) {
      for (const m of PAGE_MODULES[page]) {
        expect(modules, `${page} -> ${m}`).toContain(m);
        expect(loadManualModule(m, MANUAL_DIR), `${m} is empty`).not.toBe('');
      }
    }
    for (const m of ALWAYS_MODULES) expect(modules).toContain(m);
  });

  it('maps case-details to case-manager', () => {
    expect(modulesForPage('case-details')).toEqual(['case-manager']);
  });

  it('lets every module be reached: always loaded, or the module of some page', () => {
    const reachable = new Set<string>([...ALWAYS_MODULES, ...Object.values(PAGE_MODULES).flat()]);
    for (const m of modules) expect(reachable.has(m), `${m} is on no page`).toBe(true);
  });

  it('has an index line for every module, and no summaries for modules that are gone', () => {
    expect(Object.keys(MODULE_SUMMARIES).sort()).toEqual(modules);
    const { shared } = getManualForPage('dashboard', MANUAL_DIR);
    for (const m of modules) expect(shared).toContain(`\n- ${m}: ${MODULE_SUMMARIES[m]}`);
  });

  it('keeps every module (and README + FAQ) under its cap, so nothing is cut', () => {
    const warn = vi.spyOn(console, 'warn');
    for (const m of modules) {
      expect(loadManualModule(m, MANUAL_DIR).length, m).toBeLessThanOrEqual(MODULE_CHAR_CAP);
    }
    for (const page of EDIE_PAGES) getManualForPage(page, MANUAL_DIR);
    expect(warn).not.toHaveBeenCalled();
  });

  it('sends README, FAQ, Edie and search on every page, plus only the page module', () => {
    const team = getManualForPage('team', MANUAL_DIR);
    expect(team.shared).toContain('--- Manual page: README.md ---');
    expect(team.shared).toContain('--- Manual page: faq.md ---');
    expect(team.shared).toContain('--- Manual page: edie/getting-started.md ---');
    expect(team.shared).toContain('--- Manual page: search/getting-started.md ---');
    expect(team.shared).not.toContain('--- Manual page: team/');
    expect(team.page).toContain('--- Manual page: team/getting-started.md ---');
    expect(team.page).not.toContain('case-manager/');
    expect(team.pageModules).toEqual(['team']);
  });

  it('gives the shared part only for an unknown or missing page', () => {
    for (const page of [undefined, 'nope', 42, '__proto__']) {
      const m = getManualForPage(page, MANUAL_DIR);
      expect(m.page).toBe('');
      expect(m.pageModules).toEqual([]);
      expect(m.shared).toBe(getManualForPage('dashboard', MANUAL_DIR).shared);
    }
  });
});

describe('loadManualModule caps', () => {
  it('cuts a module over its cap at a page boundary and logs a warning', () => {
    const dir = mkdtempSync(join(tmpdir(), 'manual-'));
    mkdirSync(join(dir, 'big'));
    writeFileSync(join(dir, 'big', 'a.md'), `# A\n${'x'.repeat(MODULE_CHAR_CAP - 60)}`);
    writeFileSync(join(dir, 'big', 'b.md'), '# B\nmore');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const text = loadManualModule('big', dir);
    expect(text).toContain('--- Manual page: big/a.md ---');
    expect(text).not.toContain('big/b.md');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('big/b.md'));
  });

  it('returns empty for a missing folder', () => {
    expect(loadManualModule('missing', join(tmpdir(), 'no-such-manual-dir'))).toBe('');
  });
});
