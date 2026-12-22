-- Case Files accepts PDF/JPG/PNG/DOCX up to 50 MB (src/lib/supportedFormats.ts),
-- but this bucket only allowed images and PDFs up to 25 MB, so Word documents
-- and larger scans were rejected in Cloud Storage mode. Bring the bucket in
-- line with what the app offers. Safe to apply before or after the frontend.
update storage.buckets
set
  file_size_limit = 52428800,
  allowed_mime_types = array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
where id = 'documents';
