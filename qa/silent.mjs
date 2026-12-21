// Keep visual QA off the host audio device, including after simulated gestures.
export const silentArgs = ['--mute-audio', '--disable-audio-output', '--disable-audio-input'];

export async function silencePage(page) {
  await page.evaluateOnNewDocument(() => {
    for (const key of ['AudioContext', 'webkitAudioContext']) {
      Object.defineProperty(window, key, { value: undefined });
    }
  });
}
