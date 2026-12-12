import { act } from '@testing-library/react-native';

async function drainMicrotasks(ticks: number) {
  for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
}

export async function flushInAct(ticks = 1) {
  await act(async () => {
    await drainMicrotasks(ticks);
  });
}

export async function advanceTimersInAct(ms: number, ticks = 0) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await drainMicrotasks(ticks);
  });
}
