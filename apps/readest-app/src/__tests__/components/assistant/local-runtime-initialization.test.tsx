// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  useAssistantRuntime,
  useAssistantState,
  useLocalRuntime,
  type ChatModelAdapter,
  type ThreadHistoryAdapter,
} from '@assistant-ui/react';
import { expect, it } from 'vitest';

function Conversation() {
  const runtime = useAssistantRuntime();
  const messages = useAssistantState(({ thread }) => thread.messages);
  return (
    <>
      <button type='button' onClick={() => runtime.thread.append('Start reading')}>
        Send
      </button>
      {messages.map((message) => (
        <p key={message.id}>
          {message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')}
        </p>
      ))}
    </>
  );
}

function NotebookRuntime({
  adapter,
  history,
}: {
  adapter: ChatModelAdapter;
  history: ThreadHistoryAdapter;
}) {
  const runtime = useLocalRuntime(adapter, { adapters: { history } });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Conversation />
    </AssistantRuntimeProvider>
  );
}

it('initializes the Notebook runtime, restores history, and sends a message', async () => {
  const adapter: ChatModelAdapter = {
    async run() {
      return { content: [{ type: 'text', text: 'Ready to read' }] };
    },
  };
  const history: ThreadHistoryAdapter = {
    async load() {
      return {
        messages: [
          {
            parentId: null,
            message: {
              id: 'saved-message',
              role: 'user',
              content: [{ type: 'text', text: 'Saved conversation' }],
              createdAt: new Date(0),
              attachments: [],
              metadata: { custom: {} },
            },
          },
        ],
      };
    },
    async append() {},
  };

  render(<NotebookRuntime adapter={adapter} history={history} />);
  expect(await screen.findByText('Saved conversation')).toHaveProperty(
    'textContent',
    'Saved conversation',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Ready to read')).toHaveProperty('textContent', 'Ready to read');
});
