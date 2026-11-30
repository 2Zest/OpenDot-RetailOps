// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SessionSidebar } from './SessionSidebar';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function renderSidebar(props: {
  onCreateSession: () => void;
  onCreateNodeDurableSession?: () => void;
}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <SessionSidebar
        sessions={[]}
        activeSessionId={null}
        canModify
        onSelectSession={() => {}}
        onDeleteSession={() => {}}
        {...props}
      />,
    );
  });
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
});

describe('SessionSidebar runtime creation actions', () => {
  test('shows the explicit Node Durable action only when supplied', async () => {
    const onCreateSession = vi.fn();
    const onCreateNodeDurableSession = vi.fn();
    await renderSidebar({ onCreateSession, onCreateNodeDurableSession });

    const durableButton = container?.querySelector<HTMLButtonElement>(
      '[aria-label="新建 Node Durable 会话"]',
    );
    expect(durableButton).not.toBeNull();
    await act(async () => {
      durableButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onCreateNodeDurableSession).toHaveBeenCalledOnce();
    expect(onCreateSession).not.toHaveBeenCalled();
  });

  test('keeps the ordinary new-session action without a runtime override', async () => {
    const onCreateSession = vi.fn();
    await renderSidebar({ onCreateSession });

    expect(
      container?.querySelector('[aria-label="新建 Node Durable 会话"]'),
    ).toBeNull();
    const defaultButton = container?.querySelector<HTMLButtonElement>(
      '[aria-label="新建会话"]',
    );
    expect(defaultButton).not.toBeNull();
    await act(async () => {
      defaultButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onCreateSession).toHaveBeenCalledOnce();
  });
});
