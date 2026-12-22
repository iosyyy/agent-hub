// Designs R3 (New task: title and description as the body, one chip per field, ⌘↵ dispatches) and R4 (the task
// panel: one status row, Latest progress, a compact details grid, More, the panel's own tabs with Conversation
// first), plus the settings page's section list. Both skins; 1440 and 390; no console errors; no overflow at 390.
import { expect, type Locator, type Page, test } from '@playwright/test';

const SKINS = ['board-v2', 'material3'] as const;
type Skin = (typeof SKINS)[number];
const SIZES = [
  [1440, 900],
  [390, 844],
] as const;

async function open(page: Page, skin: Skin, path: string) {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}skin=${skin}`);
  await expect(page.locator('html')).toHaveAttribute('data-skin', skin);
  if (skin === 'material3') {
    await page.waitForFunction(
      () => !!customElements.get('md-filled-button') && !!customElements.get('md-dialog'),
    );
    await page.evaluate(() => document.fonts.ready);
  }
  return errors;
}

const noOverflow = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), {
      message: 'no horizontal overflow',
      timeout: 3000,
    })
    .toBeLessThanOrEqual(0);

const chip = (page: Page, id: string) => page.locator(`.nt-chip[data-chip="${id}"]`);
const pop = (page: Page, title: string) => page.locator(`.pal.pop[aria-label="${title}"]`);
/** Opens a chip's picker, picks the row with this text, and expects the chip to show `shown`. */
async function pick(
  page: Page,
  id: string,
  title: string,
  row: string | RegExp,
  shown: string | RegExp,
) {
  await chip(page, id).click();
  await expect(chip(page, id)).toHaveAttribute('aria-expanded', 'true');
  await pop(page, title).locator('.it', { hasText: row }).first().click();
  await expect(pop(page, title)).toHaveCount(0);
  await expect(chip(page, id).locator('b')).toHaveText(shown);
}

/** How far the dialog's own scroller overflows, and whether the box is inside the window. */
async function dialogFit(page: Page, skin: Skin) {
  return page.evaluate((m3) => {
    const host = document.querySelector(m3 ? 'md-dialog.newtask' : '.dlg.newtask')!;
    const scroller = m3 ? host.shadowRoot!.querySelector('.scroller')! : host;
    const box = (m3 ? host.shadowRoot!.querySelector('dialog')! : host).getBoundingClientRect();
    return {
      inner: scroller.scrollHeight - scroller.clientHeight,
      top: box.top,
      bottom: window.innerHeight - box.bottom,
      left: box.left,
      right: window.innerWidth - box.right,
    };
  }, skin === 'material3');
}

async function openNew(page: Page) {
  await expect(page.locator('.card').first()).toBeVisible();
  await page.keyboard.press('c');
  await expect(page.locator('.nt-chips')).toBeVisible();
}

for (const skin of SKINS) {
  for (const [width, height] of SIZES) {
    test(`new task: crumb, title, description, chips and footer fit without inner scrolling · ${skin} · ${width}`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      const errors = await open(page, skin, '/?space=HUB');
      await openNew(page);
      await expect(page.locator('.nt-crumb')).toHaveText(/^Agent Hub\s*›\s*New task/);
      await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused();
      await expect(page.getByPlaceholder('Task title (empty: the agent names it)')).toBeVisible();
      await expect(page.getByPlaceholder(/what done looks like/)).toBeVisible();
      await expect(page.locator('.nt-chip .nt-k')).toHaveText([
        'Requirement',
        'Repo',
        'Type',
        'Priority',
        'Profile',
        'Budget',
        'Parent task',
        'Tags',
        'Permission mode',
      ]);
      await expect(chip(page, 'project').locator('b')).toHaveText('Unsorted');
      await expect(chip(page, 'type').locator('b')).toHaveText('Auto');
      await expect(chip(page, 'profile').locator('b')).toHaveText('Any free');
      // footer: attach on the left, Create only and the primary Create and dispatch on the right
      const foot = page.locator(
        skin === 'material3' ? 'md-dialog.newtask [slot="actions"]' : '.dlg.newtask > .btnrow',
      );
      const xs = await foot
        .locator('.imgbtn, button.btn, md-outlined-button, md-filled-button')
        .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
      expect(xs).toEqual([...xs].sort((a, z) => a - z));
      // no label is cut short (Material buttons clip their label inside)
      const cut = await foot.locator('button.btn, md-outlined-button, md-filled-button').evaluateAll(
        (els) =>
          els.filter((e) => {
            const label = e.shadowRoot?.querySelector('.label') ?? e;
            return label.scrollWidth > label.clientWidth + 1;
          }).length,
      );
      expect(cut, 'footer labels shown in full').toBe(0);
      await expect(foot).toContainText('Create only');
      await expect(foot).toContainText('Create and dispatch');
      if (width === 1440) await expect(foot.locator('.nt-kbd')).toHaveText(/^(⌘|Ctrl )↵$/);
      const fit = await dialogFit(page, skin);
      expect(fit.inner, 'no inner scrolling in the default state').toBeLessThanOrEqual(1);
      for (const side of ['top', 'bottom', 'left', 'right'] as const)
        expect(fit[side], `the dialog is inside the window (${side})`).toBeGreaterThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`r3-newtask-${skin}-${width}.png`) });
      if (width === 390) await noOverflow(page);
      await page.keyboard.press('Escape');
      await expect(page.locator('.nt-chips')).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  test(`new task: every chip opens its picker and sets the value; ⌘↵ creates and dispatches · ${skin}`, async ({
    page,
  }) => {
    test.slow(); // nine pickers and a dispatch in one flow
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/');
    await openNew(page);
    const title = `R3 chips ${skin} ${Date.now()}`;
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
    await page
      .getByRole('textbox', { name: 'Description', exact: true })
      .fill('Done: the totals match');
    await pick(
      page,
      'project',
      'Requirement',
      'Agent Hub local workspace',
      /Agent Hub local workspace$/,
    );
    await pick(page, 'repo', 'Repo', /^agent-hub/, 'agent-hub');
    await pick(page, 'type', 'Type', 'QA / testing', 'QA / testing');
    await pick(page, 'priority', 'Priority', 'High', 'High');
    await pick(page, 'profile', 'Profile', 'Claude Sonnet 5.5', 'Claude Sonnet 5.5');
    await chip(page, 'budget').click();
    const budget = page.getByRole('textbox', { name: 'Budget cap ($)', exact: true });
    await expect(budget).toBeFocused();
    await budget.fill('4');
    await budget.press('Enter');
    await expect(chip(page, 'budget').locator('b')).toHaveText('$4');
    await chip(page, 'parent').click();
    await pop(page, 'Parent task').locator('input').fill('Catalog card');
    await pop(page, 'Parent task')
      .locator('.it', { hasText: 'Catalog card title shrinks' })
      .click();
    await expect(chip(page, 'parent').locator('b')).toHaveText(/Catalog card title shrinks/);
    // tags: several picks, the picker stays open until Esc; the dialog stays open
    await chip(page, 'tags').click();
    await pop(page, 'Tags').locator('.it', { hasText: 'Design' }).click();
    await pop(page, 'Tags').locator('.it', { hasText: 'Release' }).click();
    await expect(chip(page, 'tags').locator('b')).toHaveText('Design, Release');
    await page.keyboard.press('Escape');
    await expect(pop(page, 'Tags')).toHaveCount(0);
    await expect(page.locator('.nt-chips')).toBeVisible();
    await pick(page, 'mode', 'Permission mode', /^plan/, 'plan');

    const posted = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/api/v2/issues'),
    );
    const meta = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/meta'));
    await page.keyboard.press(skin === 'material3' ? 'Control+Enter' : 'Meta+Enter');
    expect((await posted).postDataJSON()).toMatchObject({
      title,
      body: 'Done: the totals match',
      then: 'dispatch',
      repo: 'agent-hub',
      category: 'qa',
      profile: 'sonnet',
      budget_usd: 4,
      permission_mode: 'plan',
      project_id: 'p_agent-hub',
    });
    expect((await meta).postDataJSON()).toEqual({
      priority: 'high',
      tags: ['t_design', 't_release'],
      parent_id: 'i_hub14',
    });
    await expect(page.locator('.toast', { hasText: /Created/ })).toBeVisible();
    await expect(page.locator('.panel h2')).toHaveText(title);
    await expect(page.locator('.panel .pgrid .prio.high')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`new task: an empty title and an empty budget still dispatch with ⌘↵ · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/');
    await openNew(page);
    const posted = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith('/api/v2/issues'),
    );
    await page.keyboard.press(skin === 'material3' ? 'Meta+Enter' : 'Control+Enter');
    const body = (await posted).postDataJSON() as Record<string, unknown>;
    expect(body.title).toBe('');
    expect(body.then).toBe('dispatch');
    expect(body).not.toHaveProperty('budget_usd');
    await expect(page.locator('.toast', { hasText: /Created/ })).toBeVisible();
    await expect(page.locator('.panel h2')).toHaveText('Untitled');
    expect(errors).toEqual([]);
  });
}

const row = (panel: Locator, label: string) =>
  panel.locator('.row', {
    has: panel.page().locator('span:first-child', { hasText: new RegExp(`^${label}$`) }),
  });

for (const skin of SKINS) {
  for (const [width, height] of SIZES) {
    test(`task panel: status row, latest progress, details, More, tabs · ${skin} · ${width}`, async ({
      page,
    }, info) => {
      test.slow(); // the whole panel, a reload and three tabs
      await page.setViewportSize({ width, height });
      // keep the mock's run working, so the state is the live one
      await page.request.post('/api/v2/runs/r_ip_dash/message', {
        headers: { 'X-Agent-Hub': '1' },
        data: { text: 'Go on' },
      });
      const errors = await open(page, skin, '/?issue=i_ip_dash');
      const panel = page.locator('.panel');
      await expect(panel.locator('h2')).toHaveText('Local agent dashboard');
      // one status row: pill, green dot + phrase (detail in the tooltip), the agent's progress with a bar
      const stat = panel.locator('.pstat');
      await expect(stat.locator('.stpill')).toHaveText(/^(In progress|Done) ▾$/);
      await expect(stat.locator('.stsrc.is-live')).toHaveText('Live from the agent');
      await expect(stat.locator('.stsrc')).toHaveAttribute(
        'title',
        "Reported by the agent's hooks",
      );
      await expect(stat.locator('.pprog')).toContainText('90%');
      await expect(stat.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '90');
      await expect(panel).not.toContainText('reported by hook');
      // the pill is the column picker
      await stat.locator('.stpill').click();
      await expect(pop(page, 'Column')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(pop(page, 'Column')).toHaveCount(0);
      // Latest progress replaces the claim paragraph
      await expect(panel.locator('.plast-h')).toHaveText(/^Latest progress · .+ · Claude$/);
      await expect(panel.locator('.plast-t')).toHaveText('drawing the two missing project icons');
      await expect(panel).not.toContainText('Declared by the agent');
      // details: six rows, ✦ after what the agent set
      await expect(panel.locator('.pgrid').first().locator('.row > span:first-child')).toHaveText([
        'Owner',
        'Type',
        'Priority',
        'Tags',
        'Requirement',
        'PR',
      ]);
      await expect(row(panel, 'Owner')).toContainText('Opus 5.5 · Agent Hub dispatch');
      await expect(row(panel, 'Owner').locator('.agent-logo')).toBeVisible();
      await expect(row(panel, 'Type').locator('.byagent')).toHaveText('✦');
      await expect(row(panel, 'Type').locator('.byagent')).toHaveAttribute(
        'title',
        'Set by the agent; your change locks it',
      );
      await expect(row(panel, 'Priority').locator('.byagent')).toHaveCount(0);
      await expect(panel).not.toContainText('chosen by the agent');
      await expect(row(panel, 'PR')).toContainText('#12 Merged');
      // More: closed by default, opens, and is remembered across a reload
      const more = panel.locator('.pmore-b');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(row(panel, 'Repo')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`r4-panel-${skin}-${width}.png`) });
      await more.click();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      for (const label of ['Repo', 'Parent task', 'Estimate'])
        await expect(row(panel, label)).toBeVisible();
      await expect(panel.locator('.pmore-c')).toContainText('Subtasks 2');
      await page.reload();
      await expect(panel.locator('.pmore-b')).toHaveAttribute('aria-expanded', 'true');
      await expect(row(panel, 'Repo')).toContainText('agent-hub');
      await panel.locator('.pmore-b').click();
      await expect(row(panel, 'Repo')).toHaveCount(0);
      // tabs: Conversation first and open, with the run's conversation; then Activity, Changes, Git and the rest
      const tabs = panel.getByRole('tab');
      await expect(tabs).toHaveText([
        /^Conversation$/,
        /^Activity$/,
        /^Changes( \d+)?$/,
        /^Git$/,
        /^Processes$/,
        /^Preview$/,
      ]);
      await expect(panel.getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(panel.locator('.pbody .ws')).toHaveCount(1);
      await expect(panel.locator('.pbody aside.chat')).toBeVisible();
      await panel.getByRole('tab', { name: 'Activity' }).click();
      await expect(panel.locator('.pbody .rlist')).toBeVisible();
      await expect(panel.locator('.pbody .ws')).toHaveCount(0);
      await panel.getByRole('tab', { name: 'Git' }).click();
      await expect(panel.locator('.pbody .gitc .brline')).toBeVisible();
      if (width === 390) await noOverflow(page);
      expect(errors).toEqual([]);
    });
  }

  test(`task panel: an inferred state says "From records"; sub-agents stay in Conversation's switcher · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const board = (await (await page.request.get('/api/v2/board')).json()) as {
      board?: {
        issues: {
          id: string;
          state_guessed: boolean;
          state_source?: string | null;
          archived: boolean;
        }[];
      };
      issues?: {
        id: string;
        state_guessed: boolean;
        state_source?: string | null;
        archived: boolean;
      }[];
    };
    const issues = board.board?.issues ?? board.issues ?? [];
    const guessed = issues.find(
      (i) =>
        i.state_guessed && !i.archived && i.state_source !== 'hook' && i.state_source !== 'agent',
    );
    expect(guessed, 'the mock has a task with an inferred state').toBeTruthy();
    const errors = await open(page, skin, `/?issue=${guessed!.id}&archived=1`);
    const panel = page.locator('.panel');
    const src = panel.locator('.pstat .stsrc');
    await expect(src).toHaveText('From records');
    await expect(src).not.toHaveClass(/is-live/);
    await expect(src).toHaveAttribute('title', 'Inferred from records');
    // the Antigravity task: three conversations listed; picking one moves the marker, the tabs stay the panel's
    await page.goto(`/?skin=${skin}&issue=i_ag_cart`);
    await expect(panel.locator('h2')).toHaveText('Cart totals in the checkout');
    await expect(panel.getByRole('tab', { name: 'Conversation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const ws = panel.locator('.pbody .ws');
    await expect(ws).toHaveCount(3);
    await expect(panel.locator('.pbody .ws.on')).toHaveCount(1);
    await expect(panel.locator('.pbody .ws.on')).toContainText('monitor');
    await ws.filter({ hasText: 'verifier' }).getByText('Chat on the board').click();
    await expect(panel.locator('.pbody .ws.on')).toContainText('verifier');
    await expect(panel.locator('.pbody .wtabs')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`settings: the section list scrolls to a section and follows the page · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors = await open(page, skin, '/settings');
    const nav = page.getByRole('navigation', { name: 'Sections' });
    await expect(nav.getByRole('button')).toHaveText([
      'Appearance',
      'Language',
      'Agent profiles',
      'Executors',
      'Repos and scripts',
      'Switches',
      'Column limits',
      'Editor and terminal',
      'Tags',
      'Doc directories',
      'Slash commands',
    ]);
    await expect(nav.getByRole('button', { name: 'Appearance' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('.snav-sel')).toBeHidden();
    // skin names people see; the ids stay in the config
    await expect(page.locator('.skinpick')).toContainText('Classic');
    await expect(page.locator('.skinpick')).toContainText('Material');
    await expect(page.locator('.skinpick')).not.toContainText('board-v2');
    await nav.getByRole('button', { name: 'Column limits' }).click();
    await expect(nav.getByRole('button', { name: 'Column limits' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(page.locator('#set-board h2')).toBeInViewport();
    await expect(page.getByLabel('Column limit of In review')).toBeInViewport();
    // the list stays on screen while the page is scrolled, and marks the section in view
    await expect(nav).toBeInViewport();
    await page.waitForTimeout(900); // the click's own scroll has settled
    await page.locator('#set-tags').hover();
    await page.mouse.wheel(0, 20000); // to the end of the page: the last section is the one in view
    await expect(nav.getByRole('button', { name: 'Slash commands' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await page.mouse.wheel(0, -20000);
    await expect(nav.getByRole('button', { name: 'Appearance' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(errors).toEqual([]);
  });

  test(`settings: on a phone the section list is a select at the top · ${skin}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors = await open(page, skin, '/settings');
    await expect(page.locator('#set-profiles')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Sections' })).toBeHidden();
    const sel = page.locator('.snav-sel');
    await expect(sel).toBeVisible();
    if (skin === 'material3') {
      await sel.locator('md-outlined-select').click();
      await sel.locator('md-select-option', { hasText: 'Tags' }).click();
    } else {
      await sel.locator('select').selectOption({ label: 'Tags' });
    }
    await expect(page.locator('#set-tags h2').first()).toBeInViewport();
    await expect(sel).toBeInViewport(); // it stays at the top
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
}
