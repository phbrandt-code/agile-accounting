import { useEffect, useRef, useState } from "react";
import { attachmentUrl, type Attachment } from "./api";

/** Visar ett eller flera underlag i ett popup-fönster. PDF visas i en ram, bilder direkt. */
export function AttachmentViewer({
  companyId,
  title,
  files,
  start = 0,
  onClose,
}: {
  companyId: string;
  title: string;
  files: Attachment[];
  start?: number;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(start);
  const file = files[index]!;
  const url = attachmentUrl(companyId, file.id);

  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setIndex((i) => Math.min(i + 1, files.length - 1));
      if (e.key === "ArrowLeft") setIndex((i) => Math.max(i - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [files.length]);

  return (
    <dialog
      ref={ref}
      className="viewer"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // klick utanför stänger
      }}
      aria-label={`Underlag för ${title}`}
    >
      <div className="viewer-bar">
        <strong>{title}</strong>
        <span className="muted small">{file.file_name}</span>
        {files.length > 1 && (
          <span className="viewer-nav">
            <button className="small-button" disabled={index === 0} onClick={() => setIndex(index - 1)} aria-label="Föregående">‹</button>
            <span className="small">{index + 1} / {files.length}</span>
            <button className="small-button" disabled={index === files.length - 1} onClick={() => setIndex(index + 1)} aria-label="Nästa">›</button>
          </span>
        )}
        <span className="spacer" />
        <a className="small" href={url} target="_blank" rel="noopener">Öppna i ny flik</a>
        <button className="small-button" onClick={onClose} aria-label="Stäng">✕</button>
      </div>
      <div className="viewer-body">
        {file.content_type === "application/pdf" ? (
          <iframe key={file.id} src={url} title={file.file_name} />
        ) : file.content_type.startsWith("image/") && !/hei[cf]|tiff/.test(file.content_type) ? (
          <img key={file.id} src={url} alt={file.file_name} />
        ) : (
          <p className="pad">
            Filtypen kan inte visas här. <a href={url} target="_blank" rel="noopener">Öppna {file.file_name}</a>
          </p>
        )}
      </div>
    </dialog>
  );
}
