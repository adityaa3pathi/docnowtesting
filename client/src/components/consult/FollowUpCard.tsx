'use client';
/**
 * The doctor's follow-up on a completed visit (P12): the day and what it is for, and "Book
 * follow-up" with the same doctor for the same person. Once the next visit is booked it links
 * there instead. The WhatsApp reminder links here with ?followup=1.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { Card } from '@/components/ui';
import { formatFollowUpDay } from '@/lib/consult/followUp';
import { formatIstDateTime } from '@/lib/consult/time';
import type { BookingFollowUp } from '@/lib/consult/types';

interface Props {
    followUp: BookingFollowUp;
    doctorId: string;
    doctorName: string;
    patientId: string;
    /** The family member's own view: they see the follow-up, the booker books it. */
    canBook: boolean;
    /** The free follow-up is open: the button books that instead (no charge). */
    freeHref?: string;
    /** The last IST day the free follow-up can be on (YYYY-MM-DD), with freeHref. */
    freeUntil?: string;
}

export function followUpBookHref(doctorId: string, patientId: string) {
    return `/consult/doctors/${doctorId}?patientId=${encodeURIComponent(patientId)}`;
}

export function FollowUpCard({ followUp, doctorId, doctorName, patientId, canBook, freeHref, freeUntil }: Props) {
    useEffect(() => {
        if (typeof window === 'undefined') return;
        if (new URL(window.location.href).searchParams.get('followup') === '1') document.getElementById('follow-up')?.scrollIntoView({ block: 'center' });
    }, []);

    const when = followUp.on ? formatFollowUpDay(followUp.on) : followUp.days ? `in ${followUp.days} days` : null;
    return (
        <Card id="follow-up" className="scroll-mt-24 space-y-2 p-5">
            <h2 className="text-base font-bold text-ink">{followUp.on ? `Follow-up on ${when}` : `Follow-up advised ${when}`}</h2>
            {followUp.note && <p className="text-sm text-ink">{followUp.note}</p>}
            {followUp.booked ? (
                <p className="text-sm text-ink-muted">
                    Booked for {formatIstDateTime(followUp.booked.startsAt)}.{' '}
                    <Link href={`/consult/booking/${followUp.booked.consultationId}`} className="font-semibold text-primary underline">See booking</Link>
                </p>
            ) : canBook ? (
                <>
                    <p className="text-sm text-ink-muted">{doctorName} asked to see you again. We will remind you the day before.</p>
                    {freeHref && freeUntil && <p className="text-sm font-semibold text-ink">Free if you book a time by {formatFollowUpDay(freeUntil)}.</p>}
                    <Link href={freeHref ?? followUpBookHref(doctorId, patientId)}
                        className="inline-flex h-10 items-center justify-center rounded-xl bg-primary px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {freeHref ? 'Book free follow-up' : 'Book follow-up'}
                    </Link>
                </>
            ) : (
                <p className="text-sm text-ink-muted">Your family member who booked this visit can book the follow-up.</p>
            )}
        </Card>
    );
}
