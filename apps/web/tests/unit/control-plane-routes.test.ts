
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(__dirname, '../../src/app');

const controlPlaneRoot = path.join(
  appRoot,
  '(control-plane)',
);

const staffRoot = path.join(
  controlPlaneRoot,
  'control',
  '(staff)',
);

describe('Control Plane route structure', () => {
  it('has a sibling route group rather than nesting under the customer app', () => {
    expect(
      fs.existsSync(controlPlaneRoot),
    ).toBe(true);

    expect(
      fs.existsSync(path.join(appRoot, '(app)', 'layout.tsx')),
    ).toBe(true);

    expect(
      fs.existsSync(path.join(controlPlaneRoot, 'layout.tsx')),
    ).toBe(true);
  });

  it('has an independent root layout with no customer app providers', () => {
    const source = fs.readFileSync(
      path.join(controlPlaneRoot, 'layout.tsx'),
      'utf8',
    );

    expect(source).toContain('ControlPlaneLayout');
    expect(source).toContain('robots');
    expect(source).not.toContain('AppShell');
    expect(source).not.toContain('QueryProvider');
    expect(source).not.toContain('ToastProvider');
    expect(source).not.toContain('CommandPaletteProvider');
    expect(source).not.toContain('ServiceWorkerRegister');
  });

  it('places the staff provider and shell at the authenticated route boundary', () => {
    const source = fs.readFileSync(
      path.join(staffRoot, 'layout.tsx'),
      'utf8',
    );

    expect(source).toContain('ControlPlaneProviders');
    expect(source).toContain('ControlPlaneShell');
    expect(source).toContain(
      '<ControlPlaneProviders>',
    );
    expect(source).toContain(
      '<ControlPlaneShell>',
    );

    expect(source).not.toContain('AppShell');
    expect(source).not.toContain('QueryProvider');
  });

  it('keeps staff login outside the authenticated staff layout', () => {
    const loginPath = path.join(
      controlPlaneRoot,
      'control',
      'login',
      'page.tsx',
    );

    expect(fs.existsSync(loginPath)).toBe(true);

    const source = fs.readFileSync(loginPath, 'utf8');

    expect(source).toContain('ControlPlaneLoginForm');
  });

  it('keeps staff activation outside the authenticated staff layout', () => {
    const activationPath = path.join(
      controlPlaneRoot,
      'control',
      'activate',
      'page.tsx',
    );

    expect(fs.existsSync(activationPath)).toBe(true);

    const source = fs.readFileSync(activationPath, 'utf8');

    expect(source).toContain('ControlPlaneActivationPage');
    expect(source).toContain('/api/control/v1/auth/invitation/accept');
  });

  it('keeps the staff password recovery pages outside the authenticated staff layout', () => {
    const pages = [
      {
        segment: 'forgot-password',
        component: 'ControlPlaneForgotPassword',
      },
      {
        segment: 'reset-password',
        component: 'ControlPlaneResetPassword',
      },
    ];

    for (const { segment, component } of pages) {
      const pagePath = path.join(
        controlPlaneRoot,
        'control',
        segment,
        'page.tsx',
      );

      expect(fs.existsSync(pagePath), segment).toBe(true);
      expect(fs.readFileSync(pagePath, 'utf8'), segment).toContain(
        component,
      );
    }
  });

  it('places settings, staff administration, and legacy security redirect inside the authenticated staff route group', () => {
    const settingsPath = path.join(staffRoot, 'settings', 'page.tsx');
    const securityPath = path.join(
      staffRoot,
      'account',
      'security',
      'page.tsx',
    );
    const staffPath = path.join(staffRoot, 'staff', 'page.tsx');

    expect(fs.existsSync(settingsPath)).toBe(true);
    expect(fs.readFileSync(settingsPath, 'utf8')).toContain(
      'ControlPlaneSettings',
    );

    expect(fs.existsSync(securityPath)).toBe(true);
    expect(fs.readFileSync(securityPath, 'utf8')).toContain(
      "redirect('/control/settings')",
    );

    expect(fs.existsSync(staffPath)).toBe(true);
    expect(fs.readFileSync(staffPath, 'utf8')).toContain(
      'ControlPlaneStaffAccounts',
    );
  });

  it('places analytics inside the authenticated staff route group', () => {
    const analyticsPath = path.join(
      staffRoot,
      'analytics',
      'page.tsx',
    );

    expect(fs.existsSync(analyticsPath)).toBe(true);

    const source = fs.readFileSync(analyticsPath, 'utf8');

    expect(source).toContain('ControlPlaneAnalytics');
  });

  it('retains the legacy analytics redirect to the canonical route in proxy', () => {
    const proxySource = fs.readFileSync(
      path.join(appRoot, '..', 'proxy.ts'),
      'utf8',
    );

    expect(proxySource).toContain("pathname === '/control-plane'");
    expect(proxySource).toContain("pathname.startsWith('/control-plane/')");
    expect(proxySource).toContain("'/analytics'");
    expect(proxySource).toContain('NextResponse.redirect(destination, 308)');
  });

  it('keeps the canonical staff route distinct from the legacy route', () => {
    const proxySource = fs.readFileSync(
      path.join(appRoot, '..', 'proxy.ts'),
      'utf8',
    );

    expect(proxySource).toContain("pathname === '/control'");
    expect(proxySource).toContain("pathname.startsWith('/control/')");
    expect(proxySource).toContain("pathname === '/control-plane'");
    expect(proxySource).toContain("pathname.startsWith('/control-plane/')");
    expect(proxySource).toContain('bagg_admin_session');
    expect(proxySource).toContain('bagg_session');
  });
});
