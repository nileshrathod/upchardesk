import React, { useEffect, useState } from 'react';
import {
  X,
  MessageSquare,
  Send,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ExternalLink,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { buildWhatsAppClickToChatUrl, formatTenDigitPhone } from '../lib/phone.ts';
import { formatTime12h, formatTimeRange12h } from '../lib/time.ts';
import { DEFAULT_DATE_FORMAT, formatDate, formatDateTime } from '../lib/date.ts';
import type { DateFormatOption } from '../lib/date.ts';

interface Props {
  appointmentId: string;
  clinicName: string;
  dateFormat?: DateFormatOption;
  canManage: boolean;
  onClose: () => void;
  onStatusUpdated: () => void;
  onFeedback: (msg: string, isError?: boolean) => void;
}

export const AppointmentWhatsAppDrawer: React.FC<Props> = ({
  appointmentId,
  clinicName,
  dateFormat = DEFAULT_DATE_FORMAT,
  canManage,
  onClose,
  onStatusUpdated,
  onFeedback,
}) => {
  const [loading, setLoading] = useState(true);
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const [verifyingArrival, setVerifyingArrival] = useState(false);
  const [data, setData] = useState<{
    appointment: any;
    messages: any[];
    checkinSession: any;
    whatsappStatus: any;
  } | null>(null);

  const loadTimeline = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<any>(`/api/appointments/${appointmentId}/communications`);
      setData(res);
    } catch (err: any) {
      onFeedback(err.message || 'Unable to load WhatsApp timeline.', true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTimeline();
  }, [appointmentId]);

  const handleSendArrivalCheckin = async () => {
    setSendingPrompt(true);
    try {
      const res = await apiRequest<{ deliveryStatus: string; errorDetail?: string }>(
        `/api/appointments/${appointmentId}/whatsapp/arrival-checkin`,
        { method: 'POST' }
      );
      if (res.deliveryStatus === 'sent') {
        onFeedback('Arrival check-in question sent to patient via clinic WhatsApp.');
      } else {
        onFeedback(
          `Arrival check-in prompt logged with status: ${res.deliveryStatus}${res.errorDetail ? ` (${res.errorDetail})` : ''}.`,
          res.deliveryStatus === 'failed'
        );
      }
      await loadTimeline();
      onStatusUpdated();
    } catch (err: any) {
      onFeedback(err.message || 'Could not send arrival check-in.', true);
    } finally {
      setSendingPrompt(false);
    }
  };

  const handleVerifyStaffCheckIn = async () => {
    setVerifyingArrival(true);
    try {
      await apiRequest(`/api/appointments/${appointmentId}`, {
        method: 'PATCH',
        body: { status: 'checked_in' },
      });
      onFeedback('Patient arrival verified by staff (Checked In).');
      await loadTimeline();
      onStatusUpdated();
    } catch (err: any) {
      onFeedback(err.message || 'Unable to update check-in status.', true);
    } finally {
      setVerifyingArrival(false);
    }
  };

  const appt = data?.appointment;
  const waStatus = data?.whatsappStatus;
  const manualWaLink = appt
    ? buildWhatsAppClickToChatUrl(
        appt.patient_phone,
        `Hello ${appt.patient_name}, this is ${clinicName}. Regarding your appointment (${appt.booking_reference || formatDate(appt.appointment_date, dateFormat)} at ${formatTime12h(appt.start_time)}) with ${appt.doctor_name}.`
      )
    : null;

  return (
    <div className="no-print fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex justify-end">
      <div className="w-full max-w-xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <MessageSquare className="w-5 h-5 clinic-brand-text shrink-0" />
            <div className="min-w-0">
              <h3 className="font-display font-bold text-base truncate">
                WhatsApp Communication &amp; Check-In Timeline
              </h3>
              {appt && (
                <p className="text-xs font-mono-num text-slate-500 truncate">
                  {appt.booking_reference || appt.id} · {appt.patient_name} ({formatTenDigitPhone(appt.patient_phone)})
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={loadTimeline}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Refresh timeline"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading && !data ? (
            <p className="text-xs text-slate-500 text-center py-8">Loading appointment timeline...</p>
          ) : appt ? (
            <>
              {/* Waiting 10+ Minutes Alert */}
              {appt.waiting_10_plus_minutes === 1 && (
                <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Patient Reported Waiting 10+ Minutes</p>
                    <p className="mt-0.5 opacity-90">
                      Reported via WhatsApp at{' '}
                      <span className="font-mono-num">
                        {String(appt.waiting_reported_at || '').slice(11, 19) || 'recently'}
                      </span>
                      . Please check reception queue and update the patient.
                    </p>
                  </div>
                </div>
              )}

              {/* Appointment & Arrival Status Summary */}
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 grid grid-cols-2 gap-3 text-xs">
                <div>
                  <p className="text-slate-500">Appointment Slot</p>
                  <p className="font-mono-num font-semibold mt-0.5">
                    {formatDate(appt.appointment_date, dateFormat)} · {formatTimeRange12h(appt.start_time, appt.end_time)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Booking Source &amp; Status</p>
                  <p className="font-semibold mt-0.5 capitalize">
                    {String(appt.booking_source || 'staff').replace(/_/g, ' ')} ·{' '}
                    {String(appt.status || '').replace(/_/g, ' ')}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Arrival Verification</p>
                  <p className="font-semibold mt-0.5">
                    {appt.arrival_status === 'staff_verified_checked_in'
                      ? 'Staff Verified Checked In'
                      : appt.arrival_status === 'patient_reported_arrived'
                        ? 'Patient Reported Arrived (Awaiting Staff Verification)'
                        : appt.arrival_status === 'not_arrived_yet'
                          ? 'Patient Replied: Not Arrived Yet'
                          : 'Not Reported'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">WhatsApp Consent &amp; Line</p>
                  <p className="font-semibold mt-0.5">
                    {appt.whatsapp_consent === 1 ? 'Opted In' : 'Not Consented'} ·{' '}
                    <span className="font-mono-num">{waStatus?.healthStatus || 'not_connected'}</span>
                  </p>
                </div>
              </div>

              {/* Staff Actions */}
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {appt.status !== 'checked_in' && !['completed', 'cancelled', 'no_show'].includes(appt.status) && (
                    <button
                      type="button"
                      disabled={verifyingArrival}
                      onClick={handleVerifyStaffCheckIn}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {verifyingArrival ? 'Updating...' : 'Verify Staff Check-In'}
                    </button>
                  )}

                  {!['completed', 'cancelled', 'no_show'].includes(appt.status) && (
                    <button
                      type="button"
                      disabled={sendingPrompt || appt.whatsapp_consent !== 1}
                      onClick={handleSendArrivalCheckin}
                      title={
                        appt.whatsapp_consent !== 1
                          ? 'Patient has not opted in to WhatsApp notifications'
                          : 'Send interactive arrival check-in question via clinic WhatsApp'
                      }
                      className="clinic-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg disabled:opacity-40"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {sendingPrompt ? 'Sending...' : 'Send Arrival Check-In'}
                    </button>
                  )}

                  {manualWaLink && (
                    <a
                      href={manualWaLink}
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Manual WhatsApp Chat
                    </a>
                  )}
                </div>
              )}

              {/* Check-In Session State */}
              {data?.checkinSession && (
                <div className="flex items-center justify-between text-[11px] px-3 py-2 rounded-lg bg-slate-100 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Check-In Flow State: <strong className="font-mono-num">{data.checkinSession.state}</strong>
                  </span>
                  <span className="font-mono-num">
                    Updated {String(data.checkinSession.updated_at || '').slice(11, 19)}
                  </span>
                </div>
              )}

              {/* Chronological Two-Way Message Timeline */}
              <div className="space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Message History ({data?.messages?.length || 0})
                </h4>

                {!data?.messages || data.messages.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                    No WhatsApp messages recorded for this appointment yet.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {data.messages.map((m: any) => {
                      const isInbound = m.direction === 'inbound';
                      return (
                        <div
                          key={m.id}
                          className={`flex flex-col ${isInbound ? 'items-start' : 'items-end'}`}
                        >
                          <div
                            className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-xs space-y-1.5 border ${
                              isInbound
                                ? 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100'
                                : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 text-[10px] text-slate-500">
                              <span className="font-semibold uppercase tracking-wide">
                                {isInbound ? 'Patient Reply' : m.message_type?.replace(/_/g, ' ')}
                              </span>
                              <span className="font-mono-num">
                                {formatDateTime(m.created_at, dateFormat)}
                              </span>
                            </div>

                            <p className="leading-relaxed whitespace-pre-wrap">
                              {m.interactive_reply_title || m.body_preview || '—'}
                            </p>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-800 text-[10px]">
                              <span
                                className={`font-mono-num font-semibold ${
                                  m.delivery_status === 'failed'
                                    ? 'text-red-600 dark:text-red-400'
                                    : m.delivery_status === 'read' || m.delivery_status === 'delivered' || m.delivery_status === 'sent'
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                }`}
                              >
                                Status: {m.delivery_status}
                              </span>
                              {m.needs_staff_review === 1 && (
                                <span className="font-semibold text-amber-700 dark:text-amber-400">
                                  Needs Staff Review
                                </span>
                              )}
                            </div>

                            {m.error_detail && (
                              <p className="text-[11px] text-red-600 dark:text-red-400 font-mono-num">
                                {m.error_code ? `[${m.error_code}] ` : ''}
                                {m.error_detail}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};
