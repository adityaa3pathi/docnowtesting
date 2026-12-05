// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AddressDetailsFields } from './AddressDetailsFields';
import { AddressDetailsForm, EMPTY_DETAILS } from '@/lib/addressDetails';

let host: HTMLDivElement;
let root: Root;
let seen: AddressDetailsForm;

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => { seen = EMPTY_DETAILS; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function Form({ error }: { error?: string }) {
    const [value, setValue] = useState(EMPTY_DETAILS);
    const change = (next: AddressDetailsForm) => { seen = next; setValue(next); };
    return <AddressDetailsFields value={value} onChange={change} error={error} />;
}

const radio = (name: string) => [...host.querySelectorAll('[role="radio"]')].find((b) => b.textContent?.includes(name)) as HTMLButtonElement;
function type(id: string, text: string) {
    const input = host.querySelector(`#${id}`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('AddressDetailsFields', () => {
    it('fills house, street and landmark', () => {
        act(() => root.render(<Form />));
        act(() => { type('address-house', 'Flat 302'); type('address-street', 'MG Road'); type('address-landmark', 'Near City Mall'); });
        expect(seen).toMatchObject({ house: 'Flat 302', street: 'MG Road', landmark: 'Near City Mall', label: null });
    });

    it('picks one label at a time and a second tap clears it', () => {
        act(() => root.render(<Form />));
        act(() => radio('Work').click());
        expect(seen.label).toBe('Work');
        expect(radio('Work').getAttribute('aria-checked')).toBe('true');
        act(() => radio('Home').click());
        expect(seen.label).toBe('Home');
        expect(radio('Work').getAttribute('aria-checked')).toBe('false');
        act(() => radio('Home').click());
        expect(seen.label).toBeNull();
    });

    it('shows the house error on the house field', () => {
        act(() => root.render(<Form error="Add your house / flat number" />));
        expect(host.querySelector('[role="alert"]')?.textContent).toBe('Add your house / flat number');
        expect(host.querySelector('#address-house')?.getAttribute('aria-invalid')).toBe('true');
    });
});
