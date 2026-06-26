// 通用标签字典（genre / age / authorType / readingMode / banner / applyStatus）
// 三语对齐；UI 层只调用 getLabel(lang, group, key)
// 模板里可以通过 res.locals.L 注入（见 server.js 中间件）

const dict = {
  zh: {
    genre: {
      fantasy: '奇幻',
      romance: '恋爱',
      history: '历史',
      'sci-fi': '科幻',
      mystery: '悬疑',
      horror: '恐怖',
      'slice-of-life': '日常',
      business: '商业',
      education: '知识/教育',
      'history-time-travel': '历史穿越',
      other: '其他'
    },
    age: {
      under18: '18 岁以下',
      '18-24': '18-24',
      '25-34': '25-34',
      '35-44': '35-44',
      '45plus': '45 岁以上',
      'prefer-not': '不愿透露'
    },
    authorType: {
      novel: '小说作者',
      video: '视频作者',
      both: '小说 + 视频作者',
      none: '未填写'
    },
    readingMode: {
      text: '文字阅读',
      audio: '有声收听',
      video: '短剧/视频',
      mixed: '都喜欢'
    },
    banner: {
      library: '藏书馆',
      night: '夜读',
      sakura: '樱花',
      paper: '手稿'
    },
    applyStatus: {
      pending: '审核中',
      approved: '已通过',
      rejected: '未通过',
      draft: '草稿',
      none: '尚未提交'
    },
    workStatus: {
      draft: '草稿',
      pending_review: '待审核',
      serializing: '连载中',
      completed: '已完结',
      unlisted: '已下架'
    }
  },
  ja: {
    genre: {
      fantasy: 'ファンタジー',
      romance: '恋愛',
      history: '歴史',
      'sci-fi': 'SF',
      mystery: 'ミステリー',
      horror: 'ホラー',
      'slice-of-life': '日常',
      business: 'ビジネス',
      education: '知識・教育',
      'history-time-travel': '歴史・タイムスリップ',
      other: 'その他'
    },
    age: {
      under18: '18歳未満',
      '18-24': '18〜24歳',
      '25-34': '25〜34歳',
      '35-44': '35〜44歳',
      '45plus': '45歳以上',
      'prefer-not': '回答しない'
    },
    authorType: {
      novel: '小説作者',
      video: '動画作者',
      both: '小説＋動画作者',
      none: '未入力'
    },
    readingMode: {
      text: 'テキスト読書',
      audio: '音声読書',
      video: 'ショート動画',
      mixed: '何でも'
    },
    banner: {
      library: 'ライブラリー',
      night: '夜読',
      sakura: '桜',
      paper: '原稿用紙'
    },
    applyStatus: {
      pending: '審査中',
      approved: '承認済み',
      rejected: '却下',
      draft: '下書き',
      none: '未提出'
    },
    workStatus: {
      draft: '下書き',
      pending_review: '審査待ち',
      serializing: '連載中',
      completed: '完結',
      unlisted: '非公開'
    }
  },
  en: {
    genre: {
      fantasy: 'Fantasy',
      romance: 'Romance',
      history: 'History',
      'sci-fi': 'Sci-Fi',
      mystery: 'Mystery',
      horror: 'Horror',
      'slice-of-life': 'Slice of life',
      business: 'Business',
      education: 'Education',
      'history-time-travel': 'Historical Time-Travel',
      other: 'Other'
    },
    age: {
      under18: 'Under 18',
      '18-24': '18–24',
      '25-34': '25–34',
      '35-44': '35–44',
      '45plus': '45+',
      'prefer-not': 'Prefer not to say'
    },
    authorType: {
      novel: 'Novelist',
      video: 'Video creator',
      both: 'Novel + video creator',
      none: 'Not specified'
    },
    readingMode: {
      text: 'Text reading',
      audio: 'Audio listening',
      video: 'Short videos',
      mixed: 'Anything goes'
    },
    banner: {
      library: 'Library',
      night: 'Night reading',
      sakura: 'Sakura',
      paper: 'Manuscript'
    },
    applyStatus: {
      pending: 'Under review',
      approved: 'Approved',
      rejected: 'Rejected',
      draft: 'Draft',
      none: 'Not submitted'
    },
    workStatus: {
      draft: 'Draft',
      pending_review: 'Pending Review',
      serializing: 'Serializing',
      completed: 'Completed',
      unlisted: 'Unlisted'
    }
  }
};

const SUPPORTED = ['zh', 'ja', 'en'];

function getLabel(lang, group, key) {
  const L = dict[lang] || dict.zh;
  const G = L[group] || (dict.zh[group] || {});
  if (group === 'genre' && (key === '历史穿越' || key === '歴史・タイムスリップ')) {
    return G['history-time-travel'] || key;
  }
  return G[key] != null ? G[key] : (key || '');
}

// 把所有分组注入到 res.locals.L，模板里写 L.genre.fantasy 即可
function middleware() {
  return function (req, res, next) {
    const raw = req.cookies && req.cookies.lang;
    const lang = SUPPORTED.includes(raw) ? raw : 'zh';
    res.locals.L = dict[lang] || dict.zh;
    res.locals.getLabel = function (group, key) { return getLabel(lang, group, key); };
    next();
  };
}

module.exports = { getLabel, middleware, dict, SUPPORTED };