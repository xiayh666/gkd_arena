-- Removing a shipped preset from the library does not edit its immutable protocol profile.
CREATE TABLE arena_catalog.hidden_device_model (
 device_model_id bigint PRIMARY KEY REFERENCES arena_catalog.device_model(id),
 hidden_at timestamptz NOT NULL DEFAULT current_timestamp
);
