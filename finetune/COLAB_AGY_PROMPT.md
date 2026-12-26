# 用 Colab + Antigravity CLI (`agy`) 一键炼出专属「半句模型」

你已经拥有 **Google AI Pro（每月 200 算力点 + A100 GPU）** 和 **Colab 内置 `agy`**，整个训练全自动 3 步搞定：

## 第 1 步：把 `finetune` 文件夹拖进 Google Drive
把本机目录 `半句开发/finetune/` 上传到你的 Google Drive 根目录，重命名为 **`banju-finetune`**（里面包含 `train_banju_unsloth.py`、`Banju_Colab_Train.ipynb` 以及 `data/` 下的 4 个 `.jsonl` 文件，总共仅 ~3 MB）。

## 第 2 步：在 Colab 打开 A100 运行时 + 打开终端启动 `agy`
1. 用 Google Colab 打开 `MyDrive/banju-finetune/Banju_Colab_Train.ipynb`；
2. 右上角 **更改运行时类型 → 选择 `A100 GPU`**；
3. 点左下角 **Terminal（终端）**，输入 `agy` 登录并启动 Antigravity CLI。

## 第 3 步：直接把下面这段话粘给 Colab 里的 `agy`
> 帮我在这台 Colab A100 上完成「半句」专属模型的 SFT + DPO 两阶段微调：
> 1. 先检查 `nvidia-smi` 确认是 A100/L4，并挂载 Google Drive（`/content/drive/MyDrive/banju-finetune`）。
> 2. 安装兼容当前 CUDA/PyTorch 版本的 `unsloth`、`trl`、`peft`、`bitsandbytes`、`datasets`（如遇版本冲突直接修好）。
> 3. 运行 `/content/drive/MyDrive/banju-finetune/train_banju_unsloth.py --base qwen3-8b --data-dir /content/drive/MyDrive/banju-finetune/data --out-dir /content/drive/MyDrive/banju-finetune/out-qwen3-8b --rank 32 --sft-epochs 2 --dpo-epochs 1 --export-gguf`（如果显存充裕 ≥40GB 且我想直接冲最高上限，可把 `--base` 换成 `qwen3-14b`）。
> 4. 训练中途如果 OOM，自动把 `per_device_train_batch_size` 减半、`gradient_accumulation_steps` 翻倍重试。
> 5. 跑完后读取 `out-qwen3-8b/eval_samples.json` 总结 10 组实战场景效果，确认 `lora_adapter/` 和 `gguf_q4_k_m/` 都已落盘进 Google Drive，然后提醒我断开 GPU 运行时省算力点。

---

## 训练完怎么接回「半句」？
1. **桌面贴边微信本机零延迟直连（0 托管费）**：把 Drive 里的 `gguf_q4_k_m/*.gguf` 下载回电脑，丢进 LM Studio / Ollama，在半句设置里填入本机地址即可无限畅用；
2. **公网 `banju.example.com` 线上直连**：把 `lora_adapter/` 或合并权重传到 **阿里云百炼 / 魔搭 / Modal / RunPod**（OpenAI 兼容接口），给我端点和模型名，3 分钟接进 `banju-relay` 主力位。
