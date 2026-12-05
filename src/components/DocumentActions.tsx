import { useState } from 'react';
import { Download, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { invoicesApi, quotesApi } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

type Kind = 'quote' | 'invoice';

interface DocumentActionsProps {
  kind: Kind;
  id: string;
  /** Called after Send, whatever the email outcome: the document may have changed. */
  onSent?: () => void;
  /** Hide Send, e.g. on a void invoice. */
  canSend?: boolean;
}

/** What to tell the user about the email. The server only moves the status to `sent` when it really went out. */
export function emailStatusMessage(kind: Kind, emailStatus: string, detail?: string): string {
  if (emailStatus === 'sent') return `The ${kind} was emailed.`;
  // Values from backend/src/services/documentSend.ts; only `sent` moves a draft to sent.
  if (emailStatus === 'logged') {
    return `Email is not configured (written to the server log only); the ${kind} status is unchanged.`;
  }
  if (emailStatus === 'suppressed') return `The ${kind} email template is switched off; nothing was sent.`;
  if (emailStatus === 'failed') return `${detail ?? 'The email could not be sent'}; the ${kind} status is unchanged.`;
  return `Email was not sent (${emailStatus.replace(/_/g, ' ')}); the ${kind} status is unchanged.`;
}

/** Download PDF and Send for a quote or an invoice, with the outcome of the email shown inline. */
export default function DocumentActions({ kind, id, onSent, canSend = true }: DocumentActionsProps) {
  const api = kind === 'quote' ? quotesApi : invoicesApi;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  const download = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const blob = await api.downloadPdf(id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${kind}-${id}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error: unknown) {
      setMessage({ text: getErrorMessage(error, 'The PDF could not be downloaded'), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const doc = await api.send(id);
      setMessage({ text: emailStatusMessage(kind, doc.emailStatus, doc.emailDetail), isError: doc.emailStatus !== 'sent' });
      onSent?.();
    } catch (error: unknown) {
      setMessage({ text: getErrorMessage(error, `The ${kind} could not be sent`), isError: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <Button variant="outline" onClick={download} disabled={busy}>
          <Download className="mr-2 h-4 w-4" />
          Download PDF
        </Button>
        {canSend && (
          <Button variant="outline" onClick={send} disabled={busy}>
            <Send className="mr-2 h-4 w-4" />
            Send
          </Button>
        )}
      </div>
      {message && (
        <p role={message.isError ? 'alert' : 'status'} className="text-sm">
          {message.text}
        </p>
      )}
    </div>
  );
}
