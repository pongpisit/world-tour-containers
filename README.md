# World Tour — Singapore Containers

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Fpongpisit%2Fworld-tour-containers)

This public template contains the ready-to-use packing slip parser, its OCR module (Poppler and Tesseract in a Container), and its browser app. No participant data is stored in this repository.

1. Open Singapore → Deploy in the workshop. Copy your assigned Worker name and use it in the Cloudflare deployment form. Select your lab account, then connect your GitHub repository.
2. In Workers Builds → Build variables and secrets, add the build secret LAB_PROJECT using Copy private build secret in the workshop. Never commit or share that value. The build creates the assigned PDF and manifest.
3. Use npm run build and npm run deploy in Workers Builds. Your build token needs Workers deployment permissions and Containers Edit in the lab account. If a build ran before setup finished, retry it from Deployments → View build history.
4. Open /app on the deployed Worker or return to Singapore → Verify for your stamp.
