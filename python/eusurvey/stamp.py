"""Version stamps, so that browsers and caches never show old data: web/data/versions.json lists a hash of every data file,
which the viewer puts into the address (?v=...), and index.html gets the hash of eusurvey.js. Files that are not in git
(LOCAL, built on each computer) have no entry: the viewer asks the server each time whether they have changed."""
import hashlib
import json
import os
import re

LOCAL = ('rsd.bin', 'depth.bin')


def _hash(path):
    h = hashlib.sha1()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()[:10]


def _write(path, text):
    """Write only a changed file, in one step -> changed?"""
    old = open(path, encoding='utf-8').read() if os.path.exists(path) else None
    if old == text:
        return False
    with open(path + '.part', 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(path + '.part', path)
    return True


def stamp(web='web'):
    """-> list of the files rewritten (empty: the stamps were current)"""
    data, files, done = os.path.join(web, 'data'), {}, []
    for d, sub, names in os.walk(data):
        sub[:] = [s for s in sub if not s.startswith('.') and not s.endswith('.old')]        # scratch folders of a running or failed update
        for n in names:
            rel = os.path.relpath(os.path.join(d, n), data).replace(os.sep, '/')
            if n.startswith(('.', 'cover-')) or n.endswith(('.md', '.part')) or rel in LOCAL + ('versions.json',):
                continue
            files[rel] = _hash(os.path.join(d, n))
    out = os.path.join(data, 'versions.json')
    if _write(out, '{"files": {\n' + ',\n'.join('%s: %s' % (json.dumps(k), json.dumps(files[k])) for k in sorted(files)) + '\n}}\n'):
        done.append(out)
    page = os.path.join(web, 'index.html')
    if os.path.exists(page):
        html = open(page, encoding='utf-8').read()
        new = re.sub(r'src="eusurvey\.js(\?v=\w*)?"', 'src="eusurvey.js?v=%s"' % _hash(os.path.join(web, 'eusurvey.js')), html)
        if _write(page, new):
            done.append(page)
    return done
