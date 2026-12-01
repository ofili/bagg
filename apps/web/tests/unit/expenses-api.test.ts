import { describe, expect, it } from 'vitest';

import {
  addExpensesToInvoice,
  approvePublicExpense,
  createScopeChange,
  declinePublicExpense,
  getPublicExpense,
  getReceiptUploadUrl,
  listEngagementExpenses,
  listEngagements,
  recordExpense,
  regenerateExpenseApprovalLink,
  regenerateScopeChangeApprovalLink,
  updateExpense,
  uploadReceipt,
} from '@/lib/expenses-api';

import { json, mockFetch } from '../helpers/fetch';

const lastCall = (fetchMock: ReturnType<typeof mockFetch>) => fetchMock.calls.at(-1)!;
const bodyOf = (fetchMock: ReturnType<typeof mockFetch>) => JSON.parse(String(lastCall(fetchMock).init?.body));

describe('requests', () => {
  it('lists engagements, optionally for one quote, encoding the id', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/engagements', respond: () => [] }]);

    await listEngagements();
    expect(lastCall(fetchMock).url).toBe('/api/engagements');

    await listEngagements('q 1/2');
    expect(lastCall(fetchMock).url).toBe('/api/engagements?quote_id=q%201%2F2');
    expect(lastCall(fetchMock).init?.credentials).toBe('include');
  });

  it('lists the expenses of an engagement', async () => {
    const fetchMock = mockFetch([{ match: 'GET /api/expenses/engagement/e-1', respond: () => [{ id: 'x1' }] }]);

    await expect(listEngagementExpenses('e-1')).resolves.toEqual([{ id: 'x1' }]);
    expect(lastCall(fetchMock).init?.credentials).toBe('include');
  });

  it('records an expense as JSON, in minor units', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/expenses', respond: () => ({ id: 'x9' }) }]);

    await recordExpense({
      engagement_id: 'e-1',
      amount_minor: 1_250_050,
      currency: 'NGN',
      description: 'Props',
      billable: true,
    });

    const call = lastCall(fetchMock);
    expect(call.method).toBe('POST');
    expect(call.init?.credentials).toBe('include');
    expect(new Headers(call.init?.headers).get('content-type')).toBe('application/json');
    expect(bodyOf(fetchMock)).toMatchObject({ engagement_id: 'e-1', amount_minor: 1_250_050, billable: true });
  });

  it('updates with PATCH', async () => {
    const fetchMock = mockFetch([{ match: 'PATCH /api/expenses/x1', respond: () => ({ id: 'x1' }) }]);

    await updateExpense('x1', { billable: false });

    expect(bodyOf(fetchMock)).toEqual({ billable: false });
  });

  it('adds expenses to an invoice', async () => {
    const fetchMock = mockFetch([
      {
        match: 'POST /api/expenses/add-to-invoice',
        respond: () => ({ invoice_id: 'i1', added_expense_ids: ['x1'], total_added_minor: 100, invoice_total_minor: 500 }),
      },
    ]);

    const result = await addExpensesToInvoice({ expense_ids: ['x1'], invoice_id: 'i1' });

    expect(result.total_added_minor).toBe(100);
    expect(bodyOf(fetchMock)).toEqual({ expense_ids: ['x1'], invoice_id: 'i1' });
  });

  it('creates a scope-change request for an engagement', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/engagements/e-1/scope-changes', respond: () => ({ id: 's1' }) }]);

    await createScopeChange('e-1', { title: 'Extra shoot day', delta_amount_minor: 5_000_000, send_email: true });

    expect(bodyOf(fetchMock)).toEqual({ title: 'Extra shoot day', delta_amount_minor: 5_000_000, send_email: true });
  });

  it('only emails an approval link when asked to', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/', respond: () => ({}) }]);

    await regenerateExpenseApprovalLink('x1');
    expect(lastCall(fetchMock).url).toBe('/api/expenses/x1/approval-link/regenerate?send_email=false');

    await regenerateExpenseApprovalLink('x1', true);
    expect(lastCall(fetchMock).url).toBe('/api/expenses/x1/approval-link/regenerate?send_email=true');

    await regenerateScopeChangeApprovalLink('s1');
    expect(lastCall(fetchMock).url).toBe('/api/engagements/scope-changes/s1/approval-link/regenerate?send_email=false');
  });
});

describe('receipt upload', () => {
  it('encodes the file name so odd characters cannot change the request', async () => {
    const fetchMock = mockFetch([{ match: 'POST /api/expenses/receipt-upload-url', respond: () => ({ upload_url: 'u', file_url: 'f', storage_path: 'p' }) }]);

    await getReceiptUploadUrl('lunch & drinks #3.jpg', 'e-1');

    expect(lastCall(fetchMock).url).toBe('/api/expenses/receipt-upload-url?filename=lunch+%26+drinks+%233.jpg&engagement_id=e-1');
  });

  it('puts the file straight to the storage URL', async () => {
    const fetchMock = mockFetch([{ match: 'PUT https://storage.example/upload', respond: () => new Response(null, { status: 200 }) }]);
    const file = new File(['x'], 'r.jpg', { type: 'image/jpeg' });

    await expect(uploadReceipt('https://storage.example/upload', file)).resolves.toBeUndefined();

    expect(lastCall(fetchMock).method).toBe('PUT');
    expect(lastCall(fetchMock).init?.body).toBe(file);
    // The presigned URL is for another host: Bagg's session cookie must not go with it.
    expect(lastCall(fetchMock).init?.credentials).toBeUndefined();
  });

  it('says plainly that the expense was NOT saved when the upload fails', async () => {
    mockFetch([{ match: 'PUT ', respond: () => new Response('denied', { status: 403 }) }]);

    await expect(uploadReceipt('https://storage.example/upload', new File(['x'], 'r.jpg'))).rejects.toThrow(
      'The receipt could not be uploaded, so the expense was not saved. Please try again.',
    );
  });
});

describe('client-facing approval links', () => {
  it('loads and answers an expense by its private token', async () => {
    const fetchMock = mockFetch([
      { match: 'GET /api/expenses/public/tok', respond: () => ({ id: 'x1' }) },
      { match: 'POST /api/expenses/public/tok/approve', respond: () => ({ id: 'x1' }) },
      { match: 'POST /api/expenses/public/tok/decline', respond: () => ({ id: 'x1' }) },
    ]);

    await getPublicExpense('tok');
    await approvePublicExpense('tok', 'Ada Obi');
    expect(bodyOf(fetchMock)).toEqual({ approved_by_name: 'Ada Obi' });

    await declinePublicExpense('tok', 'Too high');
    expect(bodyOf(fetchMock)).toEqual({ reason: 'Too high' });
  });
});

describe('errors', () => {
  it.each([
    ['the server\'s detail', { detail: 'Plan limit reached' }, 'Plan limit reached'],
    ['its message', { message: 'Try later' }, 'Try later'],
    ['a plain fallback', {}, 'Failed to record expense'],
  ])('uses %s', async (_label, body, expected) => {
    mockFetch([{ match: 'POST /api/expenses', respond: () => json(body, 400) }]);

    await expect(
      recordExpense({ engagement_id: 'e', amount_minor: 1, currency: 'NGN', description: 'x', billable: false }),
    ).rejects.toThrow(expected);
  });

  it('still produces a fallback message when the error body is not JSON', async () => {
    mockFetch([{ match: 'GET /api/engagements', respond: () => new Response('<html>', { status: 502 }) }]);

    await expect(listEngagements()).rejects.toThrow('Failed to load engagements');
  });
});
