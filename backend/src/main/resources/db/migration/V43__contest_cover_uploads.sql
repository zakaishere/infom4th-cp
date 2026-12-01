-- Allow uploaded contest covers served by the platform, in addition to external https URLs.
ALTER TABLE competitions DROP CONSTRAINT IF EXISTS competitions_cover_url_check;
ALTER TABLE competitions ADD CONSTRAINT competitions_cover_url_check CHECK (
    cover_url IS NULL OR (
        length(cover_url) <= 2048
        AND cover_url !~ '\s'
        AND (
            cover_url ~* '^https?://'
            OR cover_url ~* '^/api/media/covers/[a-z0-9][a-z0-9._-]*\.(png|jpe?g|gif|webp|avif)$'
        )
    )
);
