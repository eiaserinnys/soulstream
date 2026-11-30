import { useEffect } from 'react';
import { ScrollView, View } from 'react-native';
import type { ApiClient } from '../api/client';
import { ChatBody } from '../components/chat/ChatBody';
import { ClaudeRuntimeSchedulesStrip } from '../components/chat/ClaudeRuntimeSchedulesStrip';
import { ClaudeRuntimeTasksStrip } from '../components/chat/ClaudeRuntimeTasksStrip';
import { RealtimeVoiceControls } from '../components/chat/RealtimeVoiceControls';
import { useChatStore } from '../store/chatStore';
import { useTokens } from '../theme';
import { ReviewSection } from './ReviewSection';

const sessionId = 'review-chat-runtime';
const unverifiedSessionId = 'review-chat-runtime-unverified';
const tasks = {
  sessionId, sessionState: 'running' as const, runtimeSessionId: null, updatedAt: 5,
  planMode: { active: true, updatedAt: 1 },
  worktreeMode: { active: false, updatedAt: 1, worktreeAction: 'keep' },
  tasks: [
    { taskId: 'task-build', status: 'running' as const, updatedAt: 4, taskType: 'bash', isBackgrounded: true, summary: 'npm run build' },
    { taskId: 'task-review', status: 'pending' as const, updatedAt: 3, taskType: 'agent', description: 'Review the diff' },
    { taskId: 'task-test', status: 'failed' as const, updatedAt: 2, taskType: 'bash', summary: 'npm test' },
    { taskId: 'task-docs', status: 'completed' as const, updatedAt: 1, subject: 'Update the docs' },
  ],
};
const schedules = {
  sessionId, nextRunAt: '2026-11-30T15:05:09+09:00',
  schedules: [
    { scheduleId: 'schedule-daily', kind: 'cron' as const, status: 'active' as const, prompt: 'Summarize open pull requests',
      nextRunAt: '2026-11-30T15:05:09+09:00' },
    { scheduleId: 'schedule-once', kind: 'wakeup' as const, status: 'failed' as const, nextRunAt: null },
  ],
};
const api = {
  listClaudeBackgroundTasks: async () => tasks,
  getClaudeBackgroundTaskOutput: async () => ({ sessionId, taskId: 'task-build', task: tasks.tasks[0], output: '', outputAvailable: false, truncated: false }),
  stopClaudeBackgroundTask: async () => ({}),
  listClaudeSchedules: async () => schedules,
  deleteClaudeSchedule: async () => ({}),
} as unknown as ApiClient;
const unverifiedApi = {
  ...api,
  listClaudeBackgroundTasks: async () => { throw new Error('unavailable'); },
} as unknown as ApiClient;

export function ReviewChatRuntime() {
  const t = useTokens();
  useEffect(() => {
    useChatStore.getState().setClaudeRuntimeTasks(sessionId, tasks);
    useChatStore.getState().setClaudeRuntimeSchedules(sessionId, schedules);
  }, []);
  return <ScrollView testID="review-chat-runtime" style={{ flex: 1, backgroundColor: t.colors.background }}
    contentContainerStyle={{ paddingVertical: t.foundation.pageInset, gap: t.uiSpacing.lg }}>
    <ReviewSection title="실행 작업 띠">
      <ClaudeRuntimeTasksStrip sessionId={sessionId} api={api} />
      <ClaudeRuntimeTasksStrip sessionId={unverifiedSessionId} api={unverifiedApi} />
    </ReviewSection>
    <ReviewSection title="예약 띠">
      <ClaudeRuntimeSchedulesStrip sessionId={sessionId} api={api} />
    </ReviewSection>
    <ReviewSection title="음성 대화 단추">
      <View style={{ flexDirection: 'row', gap: t.spacing.md }}>
        <RealtimeVoiceControls api={api} sessionId={sessionId} backend="claude" events={[]} compact />
        <RealtimeVoiceControls api={api} sessionId={sessionId} backend="codex" events={[]} compact />
      </View>
    </ReviewSection>
    <ReviewSection title="대화 빈 상태">
      <View style={{ height: 240 }}><ChatBody sessionId={undefined} /></View>
    </ReviewSection>
  </ScrollView>;
}
