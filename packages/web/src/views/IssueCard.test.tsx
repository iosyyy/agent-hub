import { fireEvent, render } from '@testing-library/react';

import { fixtureBoard } from '@/lib/api';
import { Wrap } from '@/test-utils';

import { CARD_TAGS, IssueCard } from './IssueCard';

vi.mock('@agent-hub/ui/lib/material', () => ({ useMaterial: (on: boolean) => on }));

const b = fixtureBoard();
const waiting = b.issues.find((i) => i.id === 'i_local_0f0f0f0f')!;

describe('IssueCard', () => {
  it('board-v2, ungrouped (design A): title, needs line, requirement chip, meta row with context ring and avatar', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={waiting} selected onOpen={onOpen} />
      </Wrap>,
    );
    const card = container.querySelector('.card.sel')!;
    expect(card.querySelector('.t')).toHaveTextContent(waiting.title);
    const need = card.querySelector('.need')!;
    expect(need.querySelector('svg')).not.toBeNull();
    expect(need).toHaveTextContent(waiting.needs!);
    expect(need.textContent).not.toContain('✋');
    expect(card.querySelector('.proj span')).toHaveTextContent('ACME-1949');
    // the meta row like Jira: category icon first (design H1; repo h5 -> frontend), the task ID, priority, the agent's logo
    const first = card.querySelector('.meta')!.firstElementChild!;
    expect(first).toHaveClass('catic');
    expect(first).toHaveAttribute('data-cat', 'frontend');
    expect(first).toHaveAttribute('aria-label', 'Type: Frontend (by repo)');
    expect(card.querySelector('.meta .k')).toHaveTextContent('ACME-1949');
    expect(card.querySelector('.meta .mt')).toBeNull(); // no open PR
    expect(card.querySelector('.meta .cring')).toHaveTextContent('38%');
    const av = card.querySelector('.meta .av')!;
    expect(av.querySelector('svg.agent-logo')).toHaveAttribute('data-vendor', 'claude');
    expect(av).toHaveAttribute('title', 'Sonnet 5.5 · Dispatch'); // the live hub run, not the older Desktop chat
    expect(card.querySelector('.meta .av .lv')).not.toBeNull(); // a live Sonnet conversation
    // moved to the panel (design B): no last step, no running text, no auto-filed / pinned / inferred tags, no bar
    expect(card.querySelector('.last')).toBeNull();
    expect(card.querySelector('.ctx')).toBeNull();
    expect(card.textContent).not.toContain('running');
    expect(card.querySelector('md-ripple')).toBeNull();
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith(waiting.id);
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('the task ID is a link like a Jira key: a click opens the panel, ⌘-click is left to the browser (the full page)', () => {
    const i = b.issues.find((x) => x.space && x.seq != null) ?? b.issues[0]!;
    for (const skin of ['board-v2', 'material3'] as const) {
      const opened: string[] = [];
      const r = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={i} selected={false} onOpen={(id) => opened.push(id)} />
        </Wrap>,
      );
      const k = r.container.querySelector('.meta a.k') as HTMLAnchorElement;
      expect(k).not.toBeNull();
      expect(k.getAttribute('href')).toBe(`/issue?id=${encodeURIComponent(i.id)}`);
      fireEvent.click(k);
      expect(opened).toEqual([i.id]);
      fireEvent.click(k, { metaKey: true });
      expect(opened).toEqual([i.id]); // the card did not open again; the browser opens a new tab
      r.unmount();
    }
  });

  it('board-v2, grouped (design B): the requirement chip stays (Jira epic), no context ring', () => {
    const { container } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={waiting} selected={false} onOpen={() => {}} grouped />
      </Wrap>,
    );
    const card = container.querySelector('.card')!;
    expect(card.querySelector('button.proj')).toHaveTextContent('ACME-1949');
    expect(card.querySelector('.cring')).toBeNull();
    expect(card.querySelector('.need')).toHaveTextContent(waiting.needs!);
    expect(card.querySelector('.meta .av .lv')).not.toBeNull();
  });

  it("material3: design B's content in the same order, drawn with Material parts (2026-12-20)", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <Wrap skin="material3">
        <IssueCard board={b} issue={waiting} selected={false} onOpen={onOpen} />
      </Wrap>,
    );
    const card = container.querySelector('.card')!;
    const order = [...card.children].map((el) => el.className || el.tagName.toLowerCase());
    expect(order.slice(0, 2)).toEqual(['t', 'need']);
    expect(card.querySelector('.need .sym')).toHaveTextContent('back_hand');
    const chip = card.querySelector('md-assist-chip.reqchip')!;
    expect(chip).toHaveTextContent('ACME-1949');
    expect(chip.querySelector('[slot=icon].rsq')).not.toBeNull();
    fireEvent.click(chip); // the requirement picker, not the card
    expect(onOpen).not.toHaveBeenCalled();
    const meta = card.querySelector('.meta')!;
    expect(meta.querySelector('svg.catic')).not.toBeNull();
    expect(meta.querySelector('.k')).toHaveTextContent('ACME-');
    expect(meta.querySelector('.picon.urgent')).toHaveTextContent('⇈');
    expect(meta.querySelector('.av .lv')).not.toBeNull();
    expect(card.querySelector('.cring')).not.toBeNull(); // ungrouped, waiting: the context ring
    expect([...card.querySelectorAll('.tags .lbl')].map((x) => x.textContent)).toEqual([
      'Frontend',
      'Release',
    ]);
    expect(card.querySelector('md-ripple')).not.toBeNull();
    // the old M3-only content is gone
    expect(card.querySelector('.ctx md-linear-progress')).toBeNull();
    expect(card.querySelector('.meta .ty.sym')).toBeNull();
  });

  it('keeps the priority glyph, user tags and the approval banner (a click on it opens the card)', () => {
    const onOpen = vi.fn();
    const { container, getByText } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={waiting} selected={false} onOpen={onOpen} />
      </Wrap>,
    );
    expect(container.querySelector('.meta .picon.urgent')).toHaveTextContent('⇈');
    expect([...container.querySelectorAll('.tags .lbl')].map((x) => x.textContent)).toEqual([
      'Frontend',
      'Release',
    ]);
    expect(getByText(/Waiting for your approval: Bash/)).toBeInTheDocument();
    fireEvent.click(getByText(/Waiting for your approval: Bash/));
    expect(onOpen).toHaveBeenCalledWith(waiting.id);
  });

  it('takes a pointer press when the board passes drag handlers (grab cursor, dimmed while dragged)', () => {
    const down = vi.fn();
    const { container } = render(
      <Wrap>
        <IssueCard
          board={b}
          issue={waiting}
          selected={false}
          onOpen={() => {}}
          drag={{ dragging: true, onPointerDown: down }}
        />
      </Wrap>,
    );
    const card = container.querySelector('.card')!;
    expect(card).not.toHaveAttribute('draggable');
    expect(card).toHaveClass('grab', 'dragging');
    fireEvent.pointerDown(card);
    expect(down).toHaveBeenCalled();
  });

  it('the requirement chip is a picker button with a caret: it does not open the card', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={waiting} selected={false} onOpen={onOpen} />
      </Wrap>,
    );
    const chip = container.querySelector('.card button.proj') as HTMLButtonElement;
    expect(chip.querySelector('i')).not.toBeNull();
    expect(chip.querySelector('.car')).toHaveTextContent('▾');
    fireEvent.keyDown(chip, { key: 'Enter' });
    fireEvent.click(chip);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('meta row: back-end icon, unset priority as a muted =, Codex shows the OpenAI logo, initials when the logo fails', () => {
    const release = b.issues.find((i) => i.id === 'i_be_release')!;
    const { container } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={release} selected={false} onOpen={() => {}} />
      </Wrap>,
    );
    expect(container.querySelector('.meta .catic')).toHaveAttribute('data-cat', 'backend');
    const pi = container.querySelector('.meta .picon')!;
    expect(pi).toHaveClass('none');
    expect(pi).toHaveAttribute('title', 'Priority: not set');
    const codex = b.issues.find((i) => i.id === 'i_codex_ckb')!;
    const r2 = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={codex} selected={false} onOpen={() => {}} />
      </Wrap>,
    );
    // the vendor mark is inline SVG (no image request, nothing to fail); the tier stays in the title
    expect(r2.container.querySelector('.meta .av svg.agent-logo')).toHaveAttribute(
      'data-vendor',
      'openai',
    );
    expect(r2.container.querySelector('.meta .av img')).toBeNull();
    expect(r2.container.querySelector('.meta .catic')).toHaveAttribute('data-cat', 'backend');
    expect(r2.container.querySelector('.meta .av')).toHaveAttribute(
      'title',
      'Codex gpt-6.3 · Codex',
    );
  });

  it('parent and sub-tasks like Jira: ☰ done/total on the parent, a ↳ parent line on the child that opens the parent', () => {
    const parent = b.issues.find((i) => i.id === 'i_hub12')!;
    const child = b.issues.find((i) => i.id === 'i_hub_design')!;
    const { container } = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={parent} selected={false} onOpen={() => {}} />
      </Wrap>,
    );
    const subs = container.querySelector('.meta .subs')!;
    expect(subs).toHaveTextContent('☰ 2/2');
    expect(subs).toHaveAttribute('title', 'Subtasks: 2/2 done');
    expect(subs.previousElementSibling).toHaveClass('k'); // right after the ID
    expect(container.querySelector('.par')).toBeNull();
    const onOpen = vi.fn();
    const r2 = render(
      <Wrap skin="board-v2">
        <IssueCard board={b} issue={child} selected={false} onOpen={onOpen} />
      </Wrap>,
    );
    const par = r2.container.querySelector('button.par')!;
    expect(par).toHaveTextContent(`↳HUB-12${parent.title}`);
    expect(par.nextElementSibling).toHaveClass('proj'); // above the requirement chip
    fireEvent.click(par);
    expect(onOpen).toHaveBeenCalledWith('i_hub12');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(r2.container.querySelector('.subs')).toBeNull();
  });

  it("Enter or a click on the card's Move to… button does not open the card", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <Wrap>
        <IssueCard board={b} issue={waiting} selected={false} onOpen={onOpen} />
      </Wrap>,
    );
    const btn = container.querySelector('.card .cmove') as HTMLButtonElement;
    expect(btn).toHaveTextContent('Move to…');
    btn.focus();
    fireEvent.keyDown(btn, { key: 'Enter' });
    fireEvent.click(btn);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(container.querySelector('.card')!, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe('agent progress on the card', () => {
  it('shows the number and a bottom bar in both skins when the agent reported progress', async () => {
    const { fixtureBoard } = await import('@/lib/api');
    const b = fixtureBoard();
    const i = {
      ...b.issues[0]!,
      claims: [
        {
          session: 's',
          agent: 'claude',
          issue_id: b.issues[0]!.id,
          issue_key: '',
          requirement_id: null,
          requirement: '',
          theme: null,
          text: '',
          state: null,
          claimed_at: 1,
          updated_at: 2,
          forced: false,
          progress: '3/5',
        },
      ],
    };
    for (const skin of ['board-v2', 'material3'] as const) {
      const { container, unmount } = render(
        <Wrap skin={skin}>
          <IssueCard
            board={{ ...b, issues: [i, ...b.issues.slice(1)] }}
            issue={i}
            selected={false}
            onOpen={() => {}}
          />
        </Wrap>,
      );
      expect(container.querySelector('.meta .prog')).toHaveTextContent('3/5');
      expect((container.querySelector('.cprog > i') as HTMLElement).style.width).toBe('60%');
      unmount();
    }
  });

  it('shows two tags, then "+N" with the rest in its tooltip (board R1)', () => {
    const four = (b.tags ?? []).slice(0, 4);
    const ids = four.map((x) => x.id);
    expect(ids).toHaveLength(4);
    const names = four.map((x) => x.name);
    for (const skin of ['board-v2', 'material3'] as const) {
      const many = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={{ ...waiting, tags: ids }} selected={false} onOpen={() => {}} />
        </Wrap>,
      );
      const tags = many.container.querySelector('.tags')!;
      expect([...tags.querySelectorAll('.lbl')].map((x) => x.textContent)).toEqual(names.slice(0, CARD_TAGS));
      const more = tags.querySelector('.tag.more')!;
      expect(more).toHaveTextContent('+2');
      expect(more).toHaveAttribute('title', names.slice(2).join(', '));
      many.unmount();
      // exactly two: no "+0"
      const two = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={{ ...waiting, tags: ids.slice(0, 2) }} selected={false} onOpen={() => {}} />
        </Wrap>,
      );
      expect(two.container.querySelectorAll('.tags .lbl')).toHaveLength(2);
      expect(two.container.querySelector('.tags .more')).toBeNull();
      two.unmount();
    }
  });

  it('in a requirement lane the card has no requirement picker; ungrouped it keeps it (board R1)', () => {
    for (const [skin, chip] of [
      ['board-v2', 'button.proj'],
      ['material3', 'md-assist-chip.reqchip'],
    ] as const) {
      const lane = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={waiting} selected={false} onOpen={() => {}} grouped noReq />
        </Wrap>,
      );
      expect(lane.container.querySelector(chip)).toBeNull();
      expect(lane.container.querySelector('.card .t')).toHaveTextContent(waiting.title);
      lane.unmount();
      const flat = render(
        <Wrap skin={skin}>
          <IssueCard board={b} issue={waiting} selected={false} onOpen={() => {}} />
        </Wrap>,
      );
      expect(flat.container.querySelector(chip)).toHaveTextContent('ACME-1949');
      flat.unmount();
    }
  });

  it('100% on a card that is still In progress says "Wrapping up" at the end of the bar; not in another column', async () => {
    const { fixtureBoard } = await import('@/lib/api');
    const b = fixtureBoard();
    type I = (typeof b.issues)[number];
    const card = (column: I['column'], progress: string): I => ({
      ...b.issues[0]!,
      column,
      claims: [{ ...({} as NonNullable<I['claims']>[number]), progress, updated_at: 2 }],
    });
    for (const skin of ['board-v2', 'material3'] as const) {
      for (const [column, progress, number, wrapping] of [
        ['running', '100', '100%', true],
        ['running', '4/4', '4/4', true],
        ['running', '90', '90%', false],
        ['review', '100', '100%', false],
        ['done', '100', '100%', false],
      ] as const) {
        const i = card(column, progress);
        const { container, unmount } = render(
          <Wrap skin={skin}>
            <IssueCard
              board={{ ...b, issues: [i, ...b.issues.slice(1)] }}
              issue={i}
              selected={false}
              onOpen={() => {}}
            />
          </Wrap>,
        );
        expect(container.querySelector('.meta .prog')).toHaveTextContent(number); // the number stays
        const words = container.querySelector('.cprog-l');
        if (wrapping) {
          expect(words).toHaveTextContent('Wrapping up');
          expect(words).toHaveAttribute('aria-hidden', 'true'); // the bar's own label already says it
          expect(words!.previousElementSibling).toBe(container.querySelector('.cprog'));
        } else expect(words).toBeNull();
        expect(container.querySelector('.cprog')!.getAttribute('aria-label')).toBe(
          wrapping
            ? `${progress === '4/4' ? 'Step 4 of 4 (100%)' : 'Progress 100%'} · Wrapping up`
            : `Progress ${progress}%`,
        );
        unmount();
      }
    }
  });
});
