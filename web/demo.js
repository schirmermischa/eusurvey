var box = document.getElementById('sky'), log = document.getElementById('log');
box.addEventListener('eusurvey:tileclick', function (e) { log.textContent = e.detail.tile ? 'tile ' + e.detail.tile + ' (' + e.detail.survey + ')' : ''; });
box.addEventListener('eusurvey:selection', function (e) { log.textContent = 'lasso: ' + e.detail.tiles.length + ' tiles'; });
