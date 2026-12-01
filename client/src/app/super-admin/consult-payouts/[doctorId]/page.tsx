'use client';
import { use } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { DoctorPayout } from '@/components/admin/consult/payouts/DoctorPayout';
import { isMonthKey, istMonth } from '@/lib/consult/settlement';

export default function ConsultDoctorPayoutPage({ params, searchParams }: { params: Promise<{ doctorId: string }>; searchParams: Promise<{ month?: string }> }) {
    const { doctorId } = use(params);
    const { month } = use(searchParams);
    const latest = istMonth();
    const initial = isMonthKey(month) && month <= latest ? month : latest;
    return (
        <div className="mx-auto max-w-[900px]">
            <Link href="/super-admin/consult-payouts" className="mb-3 inline-flex items-center gap-2 text-sm text-gray-500 hover:text-gray-700">
                <ArrowLeft size={16} aria-hidden /> Back to Doctor Payouts
            </Link>
            <DoctorPayout doctorId={doctorId} initialMonth={initial} />
        </div>
    );
}
