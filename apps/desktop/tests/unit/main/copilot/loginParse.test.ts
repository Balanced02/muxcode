// What `copilot login --device-code` is allowed to show. The stdout shape was not captured live: the parser accepts the
// documented GitHub device page and a short code, and refuses every other URL.
import { describe, expect, it } from 'vitest';
import { COPILOT_LOGIN_ARGS, applyCarriageReturns, isCopilotDeviceUrl, parseCopilotLoginOutput } from '../../../../src/main/copilot/CopilotLoginRunner';

describe('the login argv', () => {
  it('is exactly login --device-code', () => {
    expect(COPILOT_LOGIN_ARGS).toEqual(['login', '--device-code']);
  });
});

describe('isCopilotDeviceUrl', () => {
  it('is https on github.com at /login/device', () => {
    expect(isCopilotDeviceUrl('https://github.com/login/device')).toBe(true);
    expect(isCopilotDeviceUrl('https://github.com/login/device/')).toBe(true);
    expect(isCopilotDeviceUrl('https://github.com/login/device?user_code=ABCD-1234')).toBe(true);
    expect(isCopilotDeviceUrl('http://github.com/login/device')).toBe(false);
    expect(isCopilotDeviceUrl('https://github.com.evil/login/device')).toBe(false);
    expect(isCopilotDeviceUrl('https://example.com/login/device')).toBe(false);
    expect(isCopilotDeviceUrl('https://accounts.x.ai/device')).toBe(false);
    expect(isCopilotDeviceUrl('not a url')).toBe(false);
  });
});

describe('parseCopilotLoginOutput', () => {
  it('reads the URL and the code from the line fake-copilot prints', () => {
    expect(parseCopilotLoginOutput('Open https://github.com/login/device and enter code ABCD-1234\n')).toEqual({
      url: 'https://github.com/login/device', userCode: 'ABCD-1234',
    });
  });

  it('waits until a URL or a named code has finished arriving', () => {
    expect(parseCopilotLoginOutput('Open https://github.com/login/device')).toEqual({});
    expect(parseCopilotLoginOutput('enter code ABCD-')).toEqual({});
  });

  it('takes user_code from the URL, and a hyphenated token on its own line', () => {
    expect(parseCopilotLoginOutput('Go to https://github.com/login/device?user_code=WXYZ-9876.\n')).toEqual({
      url: 'https://github.com/login/device?user_code=WXYZ-9876', userCode: 'WXYZ-9876',
    });
    expect(parseCopilotLoginOutput('https://github.com/login/device\nABCD-1234\n')).toEqual({
      url: 'https://github.com/login/device', userCode: 'ABCD-1234',
    });
  });

  it('ignores a URL that is not the GitHub device page', () => {
    expect(parseCopilotLoginOutput('Open https://accounts.x.ai/device and enter code ABCD-1234\n')).toEqual({ userCode: 'ABCD-1234' });
    expect(parseCopilotLoginOutput('Open https://github.com/login and enter code ABCD-1234\n')).toEqual({ userCode: 'ABCD-1234' });
  });

  it('applies carriage returns before a caller would parse a spinner', () => {
    expect(applyCarriageReturns('wait\rOpen https://github.com/login/device\r\n')).toBe('Open https://github.com/login/device\n');
  });
});
