ALTER TABLE fortnite_replay.container_interaction
    ADD COLUMN container_category TEXT
    CHECK (container_category IN (
        'standard_chest', 'buried_chest', 'rare_chest', 'relic_chest',
        'spirit_chest', 'ammo_box', 'food_box', 'loot_cannon',
        'other_container', 'unclassified'
    ) OR container_category IS NULL);
