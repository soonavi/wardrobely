"""Optional part generators (hair, garments, accessories) appended to the core."""
from __future__ import annotations

from .accessories import wardrobe_accessory_parts
from .extras import accessory_parts
from .garments import garment_parts
from .proxies import hair_parts

PART_GENERATORS: list = [hair_parts, accessory_parts, garment_parts, wardrobe_accessory_parts]
