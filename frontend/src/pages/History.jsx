import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, History as HistoryIcon } from 'lucide-react';
import { SenderHistoryDashboard } from '../components/upload/SenderHistoryDashboard';
import { QRCodeModal } from '../components/upload/QRCodeModal';

/**
 * Dedicated Sent History & Auto-Wipe Page (/history)
 */
function HistoryPage() {
  const navigate = useNavigate();
  const [qrModalItem, setQrModalItem] = useState(null);

  return (
    <div className="page-container animate-in">
      <button type="button" className="btn btn-secondary btn-sm back-btn" onClick={() => navigate('/')}>
        <ArrowLeft size={15} /> Back
      </button>

      <div className="page-header">
        <h2>
          <HistoryIcon size={20} />
          <span>Sent History</span>
        </h2>
        <p>Monitor files you sent, view expiry status, or set automatic data wipe timing.</p>
      </div>

      <SenderHistoryDashboard
        alwaysShow={true}
        onSelectTransferForQR={(item) => setQrModalItem(item)}
      />

      <QRCodeModal
        isOpen={Boolean(qrModalItem)}
        onClose={() => setQrModalItem(null)}
        transferCode={qrModalItem?.transferCode || qrModalItem?.fileId}
        shareUrl={qrModalItem?.shareUrl}
        fileName={qrModalItem?.fileName}
      />
    </div>
  );
}

export default HistoryPage;
