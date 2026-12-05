'use client';

import { Briefcase, Home, MapPin } from 'lucide-react';
import { Input } from '@/components/ui';
import { ADDRESS_LABELS, AddressDetailsForm, AddressLabel } from '@/lib/addressDetails';

const ICONS: Record<AddressLabel, typeof Home> = { Home, Work: Briefcase, Other: MapPin };

/** House (required), building/street, landmark and a Home / Work / Other choice: the address form's details step. */
export function AddressDetailsFields({ value, onChange, error }: {
    value: AddressDetailsForm;
    onChange: (next: AddressDetailsForm) => void;
    error?: string | null;
}) {
    const set = <K extends keyof AddressDetailsForm>(key: K, v: AddressDetailsForm[K]) => onChange({ ...value, [key]: v });
    return (
        <div className="space-y-3">
            <div>
                <label htmlFor="address-house" className="block text-sm font-medium mb-1">House / Flat / Floor <span className="text-red-500">*</span></label>
                <Input id="address-house" value={value.house} onChange={(e) => set('house', e.target.value)} placeholder="e.g. Flat 302, 3rd floor" maxLength={120} autoFocus
                    aria-invalid={!!error} aria-describedby={error ? 'address-house-error' : undefined} />
                {error && <p id="address-house-error" role="alert" className="text-xs text-red-600 mt-1">{error}</p>}
            </div>
            <div>
                <label htmlFor="address-street" className="block text-sm font-medium mb-1">Building / Street <span className="text-gray-400 font-normal">(optional)</span></label>
                <Input id="address-street" value={value.street} onChange={(e) => set('street', e.target.value)} placeholder="e.g. Green Apartments, MG Road" maxLength={200} />
            </div>
            <div>
                <label htmlFor="address-landmark" className="block text-sm font-medium mb-1">Landmark <span className="text-gray-400 font-normal">(optional)</span></label>
                <Input id="address-landmark" value={value.landmark} onChange={(e) => set('landmark', e.target.value)} placeholder="e.g. Near City Mall" maxLength={120} />
                <p className="text-xs text-gray-400 mt-1">Helps the phlebotomist find you</p>
            </div>
            <div>
                <span id="address-label-title" className="block text-sm font-medium mb-1">Save as</span>
                <div role="radiogroup" aria-labelledby="address-label-title" className="flex gap-2">
                    {ADDRESS_LABELS.map((label) => {
                        const Icon = ICONS[label];
                        const on = value.label === label;
                        return (
                            <button key={label} type="button" role="radio" aria-checked={on}
                                onClick={() => set('label', on ? null : label)}
                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm border transition-colors ${on ? 'border-primary bg-primary/10 text-primary font-semibold' : 'border-gray-200 text-slate-700 hover:border-primary/40'}`}>
                                <Icon className="w-3.5 h-3.5" aria-hidden /> {label}
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
