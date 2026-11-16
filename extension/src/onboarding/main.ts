import { $ } from '../shared/dom';
import { callEngine } from '../shared/messages';
import { getClassifier } from '../offscreen/models';

const modelStatus = $('model-status');
const progress = $<HTMLProgressElement>('model-progress');
const enable = $<HTMLButtonElement>('enable');
const accountStatus = $('account-status');
const form = $<HTMLFormElement>('auth');
const signOut = $<HTMLButtonElement>('sign-out');

type PromptApi = { availability(): Promise<string> };
const promptApi = (globalThis as { LanguageModel?: PromptApi }).LanguageModel;

async function showModelStatus(): Promise<void> {
  const availability = promptApi ? await promptApi.availability().catch(() => 'unavailable') : 'unavailable';
  const text: Record<string, string> = {
    available: '✅ Gemini Nano is ready. Posts are classified on this device.',
    downloadable: 'Gemini Nano is not downloaded yet.',
    downloading: 'Gemini Nano is downloading…',
    unavailable: 'This browser/device has no on-device model. FeedBouncer will run in keyword-only mode.',
  };
  modelStatus.textContent = text[availability] ?? availability;
  enable.hidden = availability === 'available' || availability === 'unavailable';
}

// Must run inside a user gesture: Chrome only starts the model download after a click.
enable.addEventListener('click', async () => {
  enable.disabled = true;
  progress.hidden = false;
  modelStatus.textContent = 'Preparing Gemini Nano…';
  try {
    await getClassifier().initializeDeviceModel((p) => (progress.value = p));
    await callEngine({ op: 'recheckModel' });
  } catch (e) {
    modelStatus.textContent = `Could not enable on-device AI: ${e instanceof Error ? e.message : e}`;
    modelStatus.className = 'warn';
    return;
  } finally {
    enable.disabled = false;
    progress.hidden = true;
  }
  await showModelStatus();
});

async function showAccount(run?: () => Promise<{ configured: boolean; user: string | null }>): Promise<void> {
  try {
    const s = await (run ?? (() => callEngine({ op: 'state' })))();
    accountStatus.className = 'muted';
    accountStatus.textContent = !s.configured
      ? 'This build has no Firebase config (.env), so accounts and cloud rule compiling are off.'
      : s.user
        ? `Signed in as ${s.user}. Rules sync across your devices.`
        : 'Not signed in. Rules stay on this browser.';
    form.hidden = !s.configured || !!s.user;
    signOut.hidden = !s.user;
  } catch (e) {
    accountStatus.className = 'warn';
    accountStatus.textContent = e instanceof Error ? e.message : String(e);
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const op = (e.submitter as HTMLButtonElement | null)?.value === 'signUp' ? 'signUp' : 'signIn';
  void showAccount(() => callEngine({ op, email: $<HTMLInputElement>('email').value, password: $<HTMLInputElement>('password').value }));
});
signOut.addEventListener('click', () => void showAccount(() => callEngine({ op: 'signOut' })));

void showModelStatus();
void showAccount();
