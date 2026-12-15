"""Named JWST fields for the widget's field menu: survey programs (checked against the target names in MAST).
Add a field with its program numbers; 'note' is shown as the menu item's tooltip.
A field whose footprints lie in several places is split by position at build time (missions.split_fields): one menu entry
per area, named after the nearest of AREAS, with a cone [ra, dec, radius] that the widget uses to pick and centre it."""
AREAS = {'COSMOS': (150.12, 2.21), 'UDS': (34.40, -5.20), 'GOODS-S': (53.12, -27.80), 'GOODS-N': (189.23, 62.24),
         'EGS': (214.95, 52.90), 'Abell 2744': (3.58, -30.39), 'NEP': (260.7, 65.8), 'IRAC Dark Field': (265.03, 68.97)}
FIELDS = [
    {'name': 'NEXUS (NEP)', 'programs': [5105], 'note': 'NEXUS, multi-cycle NIRCam/NIRSpec survey at the North Ecliptic Pole'},
    {'name': 'NEP Time-Domain Field', 'programs': [2738], 'note': 'PEARLS JWST NEP Time-Domain Field'},
    {'name': 'COSMOS-Web', 'programs': [1727], 'note': 'COSMOS-Web NIRCam/MIRI mosaic'},
    {'name': 'COSMOS-3D', 'programs': [5893], 'note': 'COSMOS-3D NIRCam grism survey'},
    {'name': 'PRIMER', 'programs': [1837]},
    {'name': 'CEERS (EGS)', 'programs': [1345]},
    {'name': 'JADES', 'programs': [1180, 1181, 1210, 1286, 1287]},
    {'name': 'NGDEEP (HUDF)', 'programs': [2079]},
    {'name': 'UNCOVER (Abell 2744)', 'programs': [2561]},
    {'name': 'GLASS (Abell 2744)', 'programs': [1324]},
    {'name': 'MINERVA', 'programs': [7814], 'note': 'NIRCam medium-band imaging of the PRIMER/CEERS fields'},
]
