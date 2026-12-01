/**
 * db.js —— 浏览器本地存储（IndexedDB）
 * 录制数据、模型、设置全部存在用户手机/电脑本地，不上传服务器。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DB = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var NAME = 'drop-sensor';
  var VER = 1;
  var _p = null;

  function open() {
    if (_p) return _p;
    _p = new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) {
        reject(new Error('浏览器不支持 IndexedDB（请用 https 或 localhost 打开，不要直接双击 html）'));
        return;
      }
      var req = indexedDB.open(NAME, VER);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('recordings')) {
          var s = db.createObjectStore('recordings', { keyPath: 'id' });
          s.createIndex('cls', 'cls', { unique: false });
          s.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return _p;
  }

  function reqp(r) {
    return new Promise(function (res, rej) {
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }

  function store(name, mode) {
    return open().then(function (db) {
      return db.transaction(name, mode || 'readonly').objectStore(name);
    });
  }

  function put(storeName, val) {
    return open().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(storeName, 'readwrite');
        t.objectStore(storeName).put(val);
        t.oncomplete = function () { res(val); };
        t.onerror = function () { rej(t.error); };
      });
    });
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  var DB = {
    open: open,

    addRecording: function (rec) {
      rec.id = rec.id || uid();
      rec.createdAt = rec.createdAt || Date.now();
      return put('recordings', rec).then(function () { return rec; });
    },

    allRecordings: function () {
      return store('recordings').then(function (s) { return reqp(s.getAll()); });
    },

    counts: function () {
      return DB.allRecordings().then(function (list) {
        var c = new Array(8).fill(0);
        list.forEach(function (r) { if (r.cls >= 0 && r.cls < c.length) c[r.cls]++; });
        return c;
      });
    },

    deleteRecording: function (id) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('recordings', 'readwrite');
          t.objectStore('recordings').delete(id);
          t.oncomplete = function () { res(true); };
          t.onerror = function () { rej(t.error); };
        });
      });
    },

    clearRecordings: function () {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('recordings', 'readwrite');
          t.objectStore('recordings').clear();
          t.oncomplete = function () { res(true); };
          t.onerror = function () { rej(t.error); };
        });
      });
    },

    getMeta: function (key) {
      return store('meta').then(function (s) { return reqp(s.get(key)); })
        .then(function (row) { return row ? row.value : null; });
    },

    setMeta: function (key, value) {
      return put('meta', { key: key, value: value });
    },

    clearAll: function () {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction(['recordings', 'meta'], 'readwrite');
          t.objectStore('recordings').clear();
          t.objectStore('meta').clear();
          t.oncomplete = function () { res(true); };
          t.onerror = function () { rej(t.error); };
        });
      });
    },

    /** 备份：录制成普通数组，方便存文件 */
    exportAll: function () {
      return DB.allRecordings().then(function (list) {
        return {
          app: 'drop-sensor',
          version: 1,
          exportedAt: new Date().toISOString(),
          recordings: list.map(function (r) {
            return {
              id: r.id, cls: r.cls, kind: r.kind, fs: r.fs || 50,
              createdAt: r.createdAt,
              samples: Array.prototype.slice.call(r.samples)
            };
          })
        };
      });
    },

    importAll: function (data) {
      if (!data || !Array.isArray(data.recordings)) throw new Error('文件格式不对');
      var n = 0;
      return data.recordings.reduce(function (p, r) {
        if (!(r.samples && r.samples.length)) return p;
        return p.then(function () {
          return DB.addRecording({
            id: r.id || uid(),
            cls: r.cls, kind: r.kind, fs: r.fs || 50,
            createdAt: r.createdAt || Date.now(),
            samples: new Float32Array(r.samples)
          }).then(function () { n++; });
        });
      }, Promise.resolve()).then(function () { return n; });
    }
  };

  return DB;
});
