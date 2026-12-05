import { MapPin, Plus } from 'lucide-react';
import { Button } from '@/components/ui';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useState } from 'react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import LocationPicker, { LocationResult } from '@/components/LocationPicker';
import { Address } from '@/types/cart';
import { AddressDetailsFields } from '@/components/address/AddressDetailsFields';
import { addressPayload, addressTitle, detailsError, EMPTY_DETAILS } from '@/lib/addressDetails';

interface AddressSelectorProps {
    addresses: Address[];
    selectedAddressId: string;
    onSelect: (id: string) => void;
    onAddressAdded: (newId?: string) => void;
}

export function AddressSelector({
    addresses,
    selectedAddressId,
    onSelect,
    onAddressAdded
}: AddressSelectorProps) {
    const [addressDialogOpen, setAddressDialogOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    
    // Two-step flow: 1) Pick location on map  2) Add house/flat details
    const [step, setStep] = useState<'map' | 'details'>('map');
    const [pickedLocation, setPickedLocation] = useState<LocationResult | null>(null);
    const [details, setDetails] = useState(EMPTY_DETAILS);
    const [detailsProblem, setDetailsProblem] = useState<string | null>(null);

    const handleLocationPicked = (location: LocationResult) => {
        setPickedLocation(location);
        setStep('details');
    };

    const handleAddAddress = async () => {
        if (!pickedLocation) return;
        const problem = detailsError(details);
        setDetailsProblem(problem);
        if (problem) return;
        try {
            setLoading(true);
            const res = await api.post('/profile/addresses', addressPayload(details, pickedLocation));
            onAddressAdded(res.data.address.id);
            handleCloseDialog();
        } catch (error: any) {
            toast.error(error.response?.data?.error || 'Failed to add address');
        } finally {
            setLoading(false);
        }
    };

    const handleCloseDialog = () => {
        setAddressDialogOpen(false);
        setStep('map');
        setPickedLocation(null);
        setDetails(EMPTY_DETAILS);
        setDetailsProblem(null);
    };

    return (
        <div className="bg-white p-4 md:p-6 rounded-xl shadow-sm border border-gray-100">
            <h3 className="font-semibold text-slate-900 mb-4 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-primary" />
                1. Sample Collection Address
            </h3>

            {addresses.length === 0 ? (
                <div className="text-center py-6 border-2 border-dashed border-gray-200 rounded-lg">
                    <p className="text-gray-500 text-sm mb-3">No addresses saved</p>
                    <Button onClick={() => setAddressDialogOpen(true)} className="gap-2" size="sm">
                        <Plus className="w-4 h-4" /> Add Address
                    </Button>
                </div>
            ) : (
                <div className="space-y-3">
                    <select
                        aria-label="Sample collection address"
                        value={selectedAddressId}
                        onChange={(e) => onSelect(e.target.value)}
                        className="w-full p-3 border border-gray-200 rounded-lg text-sm bg-gray-50 focus:bg-white transition-colors"
                    >
                        {addresses.map((addr) => (
                            <option key={addr.id} value={addr.id}>
                                {addr.label ? `${addressTitle(addr)} · ` : ''}{addr.line1}, {addr.city} - {addr.pincode}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        onClick={() => setAddressDialogOpen(true)}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-[13px] font-semibold border-2 border-dashed border-gray-200 text-slate-700 bg-gray-50 hover:bg-white hover:border-primary/40 active:scale-[0.97] transition-all duration-200"
                    >
                        <Plus className="w-4 h-4" aria-hidden /> Add New Address
                    </button>
                </div>
            )}

            {/* Add Address Dialog — Map Picker + Details */}
            <Dialog open={addressDialogOpen} onOpenChange={(open) => { if (!open) handleCloseDialog(); }}>
                <DialogContent className="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>
                            {step === 'map' ? 'Pick Collection Location' : 'Add Address Details'}
                        </DialogTitle>
                    </DialogHeader>

                    {step === 'map' ? (
                        <div className="mt-2">
                            <LocationPicker
                                onLocationSelect={handleLocationPicked}
                                height="320px"
                                showConfirm={true}
                            />
                        </div>
                    ) : (
                        <div className="space-y-4 mt-2">
                            {/* Show picked location summary */}
                            <div className="bg-purple-50 border border-purple-100 rounded-lg p-3">
                                <div className="flex items-start gap-2">
                                    <MapPin className="w-4 h-4 text-purple-600 mt-0.5 flex-shrink-0" />
                                    <div>
                                        <p className="text-sm text-purple-900">{pickedLocation?.formattedAddress}</p>
                                        <p className="text-xs text-purple-600 mt-0.5">
                                            {pickedLocation?.city}{pickedLocation?.city && pickedLocation?.pincode ? ' — ' : ''}{pickedLocation?.pincode}
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <AddressDetailsFields value={details} onChange={(next) => { setDetails(next); setDetailsProblem(null); }} error={detailsProblem} />

                            <div className="flex gap-2">
                                <Button variant="outline" onClick={() => setStep('map')} className="flex-1">
                                    ← Change Location
                                </Button>
                                <Button onClick={handleAddAddress} disabled={loading} className="flex-1">
                                    {loading ? 'Saving...' : 'Save Address'}
                                </Button>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    );
}
