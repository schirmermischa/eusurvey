"""Named JWST fields for the widget's field menu: survey programs (checked against the target names in MAST).
Add a field with its program numbers; 'note' is shown as the menu item's tooltip."""
FIELDS = [
    {'name': 'NEXUS (NEP)', 'programs': [5105], 'note': 'NEXUS, multi-cycle NIRCam/NIRSpec survey at the North Ecliptic Pole'},
    {'name': 'NEP Time-Domain Field', 'programs': [2738], 'note': 'PEARLS JWST NEP Time-Domain Field'},
    {'name': 'COSMOS-Web', 'programs': [1727], 'note': 'COSMOS-Web NIRCam/MIRI mosaic'},
    {'name': 'COSMOS-3D', 'programs': [5893], 'note': 'COSMOS-3D NIRCam grism survey'},
    {'name': 'PRIMER (COSMOS, UDS)', 'programs': [1837]},
    {'name': 'CEERS (EGS)', 'programs': [1345]},
    {'name': 'JADES (GOODS-S, GOODS-N)', 'programs': [1180, 1181, 1210, 1286, 1287]},
    {'name': 'NGDEEP (HUDF)', 'programs': [2079]},
    {'name': 'UNCOVER (Abell 2744)', 'programs': [2561]},
    {'name': 'GLASS (Abell 2744)', 'programs': [1324]},
    {'name': 'MINERVA', 'programs': [7814], 'note': 'NIRCam medium-band imaging of the PRIMER/CEERS fields'},
]
