// 心情日记推送 service worker：收到推送就弹一条提醒，点开回到日记页
self.addEventListener('push', function (event) {
  var data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) {}
  var title = data.title || 'YANG 更新了心情 💗';
  var options = {
    body: data.body || '快来看看今天的心情吧',
    data: { url: data.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf(self.location.origin) === 0) { return list[i].focus(); }
      }
      return self.clients.openWindow(url);
    })
  );
});
