import { useEffect, useState } from 'react';
import { IconCheck, IconClose, IconCopy } from '../Icons';

interface TencentAsrGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenUrl: (url: string) => void;
}

interface GuideStep {
  id: string;
  shortLabel: string;
  title: string;
  url: string;
  urlLabel: string;
  description: string;
  note: string;
}

const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'asr',
    shortLabel: '1 · 开通免费额度',
    title: '开通语音识别 ASR（自动领取每月 5 小时）',
    url: 'https://console.cloud.tencent.com/asr',
    urlLabel: '前往语音识别控制台',
    description:
      '登录腾讯云并完成个人实名认证，进入「语音识别 ASR」控制台点击「立即开通」，系统会自动下发每月 5 小时实时语音识别免费资源包。',
    note: '按每天口语练习 10 分钟计算，每月 5 小时日常完全够用；未配置或断网时会自动回退本地 Whisper。',
  },
  {
    id: 'appid',
    shortLabel: '2 · 复制 AppId',
    title: '在账号基本信息页复制纯数字 AppId',
    url: 'https://console.cloud.tencent.com/developer',
    urlLabel: '前往账号基本信息页',
    description:
      '点击腾讯云控制台右上角头像，进入「账号信息 → 基本信息」，找到「APPID」右侧的一串纯数字（如 1301234567），复制并填入 Lirio 的 AppId。',
    note: '注意：AppId 是一串纯数字，并非账号名称或邮箱。',
  },
  {
    id: 'keys',
    shortLabel: '3 · 创建密钥',
    title: '在访问管理中新建 SecretId 与 SecretKey',
    url: 'https://console.cloud.tencent.com/cam/capi',
    urlLabel: '前往 API 密钥管理页',
    description:
      '进入「访问管理 → API 密钥管理」，点击「新建密钥」生成一组密钥；SecretKey 仅在创建弹窗中显示一次，请立即复制并填入 Lirio。',
    note: '安全建议：可创建子账号并仅授予 QcloudASRFullAccess 权限；所有密钥仅保存在你本机。',
  },
];

const IconExternalLink = ({ size = 14 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M14 4.5h5.5V10" />
    <path d="M10.5 13.5 19.5 4.5" />
    <path d="M18.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 6 5.5h4" />
  </svg>
);

const IconSparkClock = ({ size = 15 }: { size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 1.8" />
  </svg>
);

function StepSchematic({ stepIndex }: { stepIndex: number }) {
  if (stepIndex === 0) {
    return (
      <svg
        viewBox="0 0 560 252"
        width="100%"
        role="img"
        aria-label="腾讯云语音识别 ASR 控制台开通与每月 5 小时免费额度示意图"
        style={{ display: 'block', fontFamily: 'var(--font-sans)' }}
      >
        {/* Browser window */}
        <rect x="8" y="8" width="544" height="236" rx="14" fill="var(--surface)" />
        {/* Browser top bar */}
        <rect x="8" y="8" width="544" height="32" rx="14" fill="var(--surface-2)" />
        <rect x="8" y="26" width="544" height="14" fill="var(--surface-2)" />
        <circle cx="28" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <circle cx="42" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <circle cx="56" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <rect x="76" y="15" width="320" height="18" rx="9" fill="var(--bg)" />
        <text x="90" y="27.5" fontSize="10.5" fill="var(--muted)">
          console.cloud.tencent.com/asr
        </text>

        {/* Left sidebar */}
        <rect x="16" y="48" width="124" height="186" rx="10" fill="var(--bg)" />
        <text x="30" y="71" fontSize="10.5" fontWeight="600" fill="var(--muted)">
          语音识别 ASR
        </text>
        <text x="30" y="97" fontSize="10.5" fill="var(--subtle)">
          控制台概览
        </text>
        <rect x="22" y="108" width="112" height="26" rx="8" fill="var(--accent-soft)" />
        <text x="30" y="125" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
          实时语音识别
        </text>
        <text x="30" y="152" fontSize="10.5" fill="var(--subtle)">
          资源包管理
        </text>
        <text x="30" y="176" fontSize="10.5" fill="var(--subtle)">
          调用统计
        </text>

        {/* Main content card */}
        <rect x="150" y="48" width="392" height="186" rx="10" fill="var(--bg)" />
        <text x="168" y="75" fontSize="13.5" fontWeight="600" fill="var(--text-strong)">
          实时语音识别 · WebSocket
        </text>
        <rect x="336" y="60" width="112" height="22" rx="11" fill="var(--accent-soft)" />
        <text
          x="392"
          y="74.5"
          fontSize="10.5"
          fontWeight="600"
          fill="var(--accent-bright)"
          textAnchor="middle"
        >
          每月免费 5 小时
        </text>

        <rect x="168" y="94" width="356" height="62" rx="10" fill="var(--surface)" />
        <text x="182" y="116" fontSize="11.5" fontWeight="600" fill="var(--text)">
          个人开发者每月赠 5 小时实时转写免费额度
        </text>
        <text x="182" y="136" fontSize="10.5" fill="var(--muted)">
          实名认证并开通服务后自动到账，零门槛试用，超额前随时可查用量
        </text>

        {/* Highlighted Activate Button */}
        <rect
          x="164"
          y="170"
          width="116"
          height="36"
          rx="11"
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeDasharray="4 3"
        />
        <rect x="168" y="174" width="108" height="28" rx="8" fill="var(--primary-bg)" />
        <text
          x="222"
          y="192"
          fontSize="11.5"
          fontWeight="600"
          fill="var(--primary-text)"
          textAnchor="middle"
        >
          立即开通服务
        </text>

        {/* Numbered callout badge 1 */}
        <circle cx="296" cy="188" r="10" fill="var(--accent)" />
        <text
          x="296"
          y="191.5"
          fontSize="10.5"
          fontWeight="700"
          fill="var(--primary-text)"
          textAnchor="middle"
        >
          1
        </text>
        <text x="314" y="191.5" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
          点击开通即享每月 5 小时免费
        </text>
      </svg>
    );
  }

  if (stepIndex === 1) {
    return (
      <svg
        viewBox="0 0 560 252"
        width="100%"
        role="img"
        aria-label="腾讯云账号基本信息页获取 AppId 示意图"
        style={{ display: 'block', fontFamily: 'var(--font-sans)' }}
      >
        <rect x="8" y="8" width="544" height="236" rx="14" fill="var(--surface)" />
        {/* Browser top bar */}
        <rect x="8" y="8" width="544" height="32" rx="14" fill="var(--surface-2)" />
        <rect x="8" y="26" width="544" height="14" fill="var(--surface-2)" />
        <circle cx="28" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <circle cx="42" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <circle cx="56" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
        <rect x="76" y="15" width="320" height="18" rx="9" fill="var(--bg)" />
        <text x="90" y="27.5" fontSize="10.5" fill="var(--muted)">
          console.cloud.tencent.com/developer
        </text>
        <rect x="446" y="15" width="90" height="18" rx="9" fill="var(--accent-soft)" />
        <text
          x="491"
          y="27.5"
          fontSize="10"
          fontWeight="600"
          fill="var(--accent-bright)"
          textAnchor="middle"
        >
          账号信息 ▾
        </text>

        {/* Left sidebar */}
        <rect x="16" y="48" width="124" height="186" rx="10" fill="var(--bg)" />
        <text x="30" y="71" fontSize="10.5" fontWeight="600" fill="var(--muted)">
          账号中心
        </text>
        <rect x="22" y="82" width="112" height="26" rx="8" fill="var(--accent-soft)" />
        <text x="30" y="99" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
          基本信息
        </text>
        <text x="30" y="128" fontSize="10.5" fill="var(--subtle)">
          实名认证
        </text>
        <text x="30" y="152" fontSize="10.5" fill="var(--subtle)">
          安全设置
        </text>

        {/* Account info card */}
        <rect x="150" y="48" width="392" height="186" rx="10" fill="var(--bg)" />
        <text x="168" y="74" fontSize="13.5" fontWeight="600" fill="var(--text-strong)">
          账号基本信息
        </text>

        <text x="168" y="106" fontSize="11" fill="var(--muted)">
          账号昵称
        </text>
        <text x="260" y="106" fontSize="11" fill="var(--text)">
          Lirio_User
        </text>

        <text x="168" y="132" fontSize="11" fill="var(--muted)">
          主账号 ID
        </text>
        <text x="260" y="132" fontSize="11" fill="var(--subtle)">
          10002849xxxx
        </text>

        {/* Highlighted APPID row */}
        <rect
          x="160"
          y="148"
          width="370"
          height="42"
          rx="10"
          fill="var(--accent-soft)"
          stroke="var(--accent)"
          strokeWidth="1.75"
        />
        <text x="172" y="173" fontSize="11.5" fontWeight="700" fill="var(--accent-bright)">
          APPID
        </text>
        <rect x="252" y="156" width="128" height="26" rx="7" fill="var(--surface)" />
        <text x="264" y="173" fontSize="12.5" fontWeight="700" fill="var(--text-strong)">
          1301234567
        </text>
        <circle cx="404" cy="169" r="10" fill="var(--accent)" />
        <text
          x="404"
          y="172.5"
          fontSize="10.5"
          fontWeight="700"
          fill="var(--primary-text)"
          textAnchor="middle"
        >
          2
        </text>
        <text x="421" y="172.5" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
          复制纯数字填入
        </text>

        <text x="168" y="214" fontSize="10.5" fill="var(--muted)">
          认证状态：已完成个人实名认证
        </text>
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 560 252"
      width="100%"
      role="img"
      aria-label="腾讯云访问管理 API 密钥页新建 SecretId 与 SecretKey 示意图"
      style={{ display: 'block', fontFamily: 'var(--font-sans)' }}
    >
      <rect x="8" y="8" width="544" height="236" rx="14" fill="var(--surface)" />
      {/* Browser top bar */}
      <rect x="8" y="8" width="544" height="32" rx="14" fill="var(--surface-2)" />
      <rect x="8" y="26" width="544" height="14" fill="var(--surface-2)" />
      <circle cx="28" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
      <circle cx="42" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
      <circle cx="56" cy="24" r="4" fill="var(--subtle)" opacity="0.5" />
      <rect x="76" y="15" width="320" height="18" rx="9" fill="var(--bg)" />
      <text x="90" y="27.5" fontSize="10.5" fill="var(--muted)">
        console.cloud.tencent.com/cam/capi
      </text>

      {/* Left sidebar */}
      <rect x="16" y="48" width="124" height="186" rx="10" fill="var(--bg)" />
      <text x="30" y="71" fontSize="10.5" fontWeight="600" fill="var(--muted)">
        访问管理 CAM
      </text>
      <text x="30" y="97" fontSize="10.5" fill="var(--subtle)">
        用户列表
      </text>
      <rect x="22" y="108" width="112" height="26" rx="8" fill="var(--accent-soft)" />
      <text x="30" y="125" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
        API 密钥管理
      </text>
      <text x="30" y="152" fontSize="10.5" fill="var(--subtle)">
        策略管理
      </text>

      {/* Main content */}
      <rect x="150" y="48" width="392" height="186" rx="10" fill="var(--bg)" />
      <text x="168" y="74" fontSize="13.5" fontWeight="600" fill="var(--text-strong)">
        API 密钥管理
      </text>

      {/* Create Key button */}
      <rect x="438" y="56" width="88" height="26" rx="8" fill="var(--primary-bg)" />
      <text
        x="482"
        y="73"
        fontSize="11"
        fontWeight="600"
        fill="var(--primary-text)"
        textAnchor="middle"
      >
        + 新建密钥
      </text>

      {/* Highlighted Key Card */}
      <rect
        x="166"
        y="94"
        width="360"
        height="102"
        rx="10"
        fill="var(--surface)"
        stroke="var(--accent)"
        strokeWidth="1.6"
      />
      <text x="180" y="114" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
        新建密钥成功（SecretKey 仅展示一次）
      </text>

      {/* SecretId row */}
      <text x="180" y="142" fontSize="11" fontWeight="600" fill="var(--muted)">
        SecretId
      </text>
      <rect x="256" y="126" width="194" height="24" rx="6" fill="var(--accent-soft)" />
      <text x="266" y="142" fontSize="11" fontWeight="600" fill="var(--text-strong)">
        AKID9xK2••••••••8mQ1
      </text>
      <text x="462" y="142" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
        复制
      </text>

      {/* SecretKey row */}
      <text x="180" y="176" fontSize="11" fontWeight="600" fill="var(--muted)">
        SecretKey
      </text>
      <rect x="256" y="160" width="194" height="24" rx="6" fill="var(--accent-soft)" />
      <text x="266" y="176" fontSize="11" fontWeight="600" fill="var(--text-strong)">
        mT4pL••••••••••9wRz
      </text>
      <text x="462" y="176" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
        复制
      </text>

      {/* Callout badge 3 */}
      <circle cx="176" cy="215" r="10" fill="var(--accent)" />
      <text
        x="176"
        y="218.5"
        fontSize="10.5"
        fontWeight="700"
        fill="var(--primary-text)"
        textAnchor="middle"
      >
        3
      </text>
      <text x="193" y="218.5" fontSize="10.5" fontWeight="600" fill="var(--accent-bright)">
        新建并立刻复制 SecretId 与 SecretKey 填入下方设置
      </text>
    </svg>
  );
}

export function TencentAsrGuideModal({
  isOpen,
  onClose,
  onOpenUrl,
}: TencentAsrGuideModalProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setStepIndex(0);
      setCopiedUrl(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const current = GUIDE_STEPS[stepIndex] || GUIDE_STEPS[0];

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(current.url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1600);
    } catch {
      /* ignore clipboard denial */
    }
  };

  return (
    <div
      className="tencent-guide-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="腾讯云实时语音识别配置指南"
      onClick={onClose}
    >
      <div className="tencent-guide-card" onClick={(e) => e.stopPropagation()}>
        <div className="tencent-guide-head">
          <div className="tencent-guide-head-title">
            <h3>腾讯云实时语音识别 · 3 步获取配置</h3>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭"
            aria-label="关闭配置指南"
            onClick={onClose}
          >
            <IconClose size={16} />
          </button>
        </div>

        <div className="tencent-guide-free-banner">
          <span className="tencent-guide-free-icon">
            <IconSparkClock size={15} />
          </span>
          <div className="tencent-guide-free-copy">
            <strong>每月免费 5 小时实时语音识别额度</strong>
            <span>
              腾讯云个人账号完成实名认证并开通 ASR 后自动到账，日常口语练耳几乎零成本；未配置或断网时自动无缝回退内置 Whisper。
            </span>
          </div>
        </div>

        <div className="tencent-guide-steps" role="tablist" aria-label="配置步骤">
          {GUIDE_STEPS.map((step, idx) => (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={stepIndex === idx}
              className={`tencent-guide-step-pill ${stepIndex === idx ? 'active' : ''}`}
              onClick={() => {
                setStepIndex(idx);
                setCopiedUrl(false);
              }}
            >
              {step.shortLabel}
            </button>
          ))}
        </div>

        <div className="tencent-guide-diagram">
          <StepSchematic stepIndex={stepIndex} />
        </div>

        <div className="tencent-guide-desc">
          <div className="tencent-guide-desc-title">{current.title}</div>
          <p>{current.description}</p>
          <small>{current.note}</small>
        </div>

        <div className="tencent-guide-foot">
          <div className="tencent-guide-link-group">
            <button
              type="button"
              className="ghost-pill-btn tencent-guide-open-btn"
              onClick={() => onOpenUrl(current.url)}
            >
              <span>{current.urlLabel}</span>
              <IconExternalLink size={13} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title={copiedUrl ? '已复制链接' : `复制链接：${current.url}`}
              aria-label="复制当前步骤控制台链接"
              onClick={() => void handleCopyUrl()}
            >
              {copiedUrl ? <IconCheck size={14} /> : <IconCopy size={14} />}
            </button>
          </div>

          <div className="tencent-guide-nav">
            {stepIndex > 0 && (
              <button
                type="button"
                className="ghost-pill-btn"
                onClick={() => {
                  setStepIndex((i) => Math.max(0, i - 1));
                  setCopiedUrl(false);
                }}
              >
                上一步
              </button>
            )}
            {stepIndex < GUIDE_STEPS.length - 1 ? (
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  setStepIndex((i) => Math.min(GUIDE_STEPS.length - 1, i + 1));
                  setCopiedUrl(false);
                }}
              >
                下一步
              </button>
            ) : (
              <button type="button" className="primary-btn" onClick={onClose}>
                去填写配置
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
