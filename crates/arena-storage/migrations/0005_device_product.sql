-- Optional, immutable product-asset association; built-in profiles retain their original hashes.
ALTER TABLE arena_catalog.device_model_revision ADD COLUMN product_key text CHECK (product_key ~ '^[a-zA-Z0-9_.-]{1,64}$');
